import test from 'node:test'
import assert from 'node:assert/strict'
import { taskQueue } from '../src/app/task-queue.js'
import { sessions } from '../src/storage/storage.js'
import { bridge } from '../src/app/bridge.js'
import { telegram, callbackMessage } from '../src/telegram/telegram.js'
import { sendExport } from '../src/telegram/attachments.js'
const tick = () => new Promise(r => setImmediate(r))
const room = 'owner/1/0'
const message = { chat:{id:1,type:'private'}, from:{id:1}, message_id:1 }
function queueFixture(t, extra={}) {
  const store=sessions(':memory:')
  store.write(room,{active:1,list:[{name:'Original',workspace:'/test/a',account:'main'}]})
  const runs=[], sent=[]
  const config={store,belongs:()=>true,svc:{available:()=>true,home:()=>'/test'},send:async (_,s)=>sent.push(s),run:turn=>new Promise(resolve=>runs.push({turn,resolve})),...extra}
  const queue=taskQueue(config)
  const add=(request='task')=>queue.enqueue({room,n:1,uid:store.read(room).list[0].uid,profile:'owner',request,files:[],direct:true,message,context:{}})
  t.after(async()=>{queue.close();queue.emergency();for(const r of runs)r.resolve('cleanup');await tick();store.close()})
  return {store,queue,config,runs,sent,add}
}
function bridgeFixture(t, extra={}) {
  const store=sessions(':memory:'),runs=[],sent=[],cards=[]
  const svc={namespace:()=> 'owner',profile:()=> 'owner',workspace:'/test/a',mode:'workspace-write',model:'base',available:()=>true,home:()=>'/test',models:async()=>[{name:'base',efforts:['high','low']}],...extra.svc}
  const handle=bridge({owner:1,me:{id:2,username:'demo'},store,mode:'workspace-write',svc,send:async(m,s,k)=>sent.push({text:s,keys:k}),run:turn=>new Promise(resolve=>runs.push({turn,resolve})),...extra,svc})
  const msg=(text,more={})=>handle({...message,text,...more})
  t.after(async()=>{await msg('/stopall');for(const r of runs)r.resolve('cleanup');await tick();store.close()})
  return {store,runs,sent,msg,handle,svc}
}

test('A: restart must retire the existing Pause/Stop card',async t=>{
  const operations=[]
  const f=queueFixture(t,{progress:(...args)=>{operations.push('created');return {stop:async()=>operations.push('stopped')}}})
  f.add();void f.queue.pump()
  const recovered=sessions(':memory:')
  recovered.write(room,f.store.read(room));recovered.write('jobs',f.store.read('jobs'))
  const restart=taskQueue({...f.config,store:recovered,send:async()=>operations.push('recovered')})
  assert.equal(restart.jobs.length,1)
  assert.equal(restart.jobs[0].held,true)
  restart.close()
  await tick()
  recovered.close()
  assert.ok(operations.length>1,'Restart discards the started job without repairing or replacing its card')
})

test('B: a transient progress-edit failure must not duplicate active controls',async t=>{
  t.mock.timers.enable({apis:['setInterval']})
  const cards=new Map();let seq=0,fail=true
  const view=telegram(async(method,p)=>{
    if(method==='editMessageText' && fail){fail=false;throw Object.assign(Error('temporary failure'),{telegramCode:500})}
    const id=method==='sendMessage'?++seq:p.message_id
    cards.set(id,p);return {message_id:id}
  }).progress(message,1,false,'test','/stop token',undefined,'/pause token')
  await tick();t.mock.timers.tick(4000);await tick();await view.finish('done')
  const stale=[...cards.values()].filter(p=>p.reply_markup?.inline_keyboard?.flat().some(b=>/^\/(stop|pause)/.test(b.callback_data)))
  assert.equal(stale.length,0,'A duplicate progress card remains with live-looking controls')
})

test('C: stop feedback must not wait behind an outstanding progress edit',async t=>{
  t.mock.timers.enable({apis:['setInterval']})
  const calls=[];let unblock
  const view=telegram(async(method,p)=>{calls.push(p);if(method==='editMessageText'&&p.text.includes('Working'))return new Promise(r=>{unblock=()=>r({message_id:1})});return {message_id:1}}).progress(message,1)
  await tick();t.mock.timers.tick(4000);await tick()
  const stopped=view.stop();await tick()
  const visible=calls.some(p=>p.text.includes('Stopped'))
  unblock();await stopped
  assert.equal(visible,true,'Stop response is serialized behind a pending network refresh')
})

test('D: failed result delivery must remain recoverable instead of disappearing from queue',async t=>{
  let attempts=0
  const f=queueFixture(t,{send:async()=>{attempts++;throw Error('network failure')}})
  f.add();const done=f.queue.pump();f.runs[0].resolve('finished answer');await done
  await f.queue.pump()
  assert.equal(f.store.read('deliveries').items[0].answer, 'finished answer')
  await f.queue.retryDeliveries()
  assert.equal(attempts, 2)
  assert.equal(f.queue.jobs.length, 0, 'Delivery failure must not hold a worker lane')
})

test('E: automatic continue after settings changes must not display a stale Resume button',async t=>{
  const paused=[]
  const f=queueFixture(t,{progress:()=>({pause:async token=>paused.push(token),stop:async()=>{},finish:async()=>{}})})
  f.add();void f.queue.pump();const token=f.queue.pause(room,1);f.queue.resumeSession(room,1,token);await tick()
  assert.equal(f.runs.length,2)
  assert.equal(paused.length,0,'Old turn reports Paused and offers an already-invalid Resume token while replacement runs')
})

test('F: background session saves must preserve a rename made during work',async t=>{
  const f=queueFixture(t);f.add();void f.queue.pump()
  const before=f.store.read(room),changed=structuredClone(before);changed.list[0].name='Renamed';f.store.saveChanges(room,before,changed)
  f.runs[0].turn.save('provider-thread')
  assert.equal(f.store.read(room).list[0].name,'Renamed','Worker writes its stale whole-session snapshot over the newer name')
})

test('G: a photo fallback must respect cancellation before sending its document',async()=>{
  const controller=new AbortController();const calls=[]
  const request=async(url,opts)=>{calls.push({url,signal:opts.signal});if(calls.length===1){controller.abort();return {status:400,json:async()=>({ok:false})}}return {status:200,json:async()=>({ok:true})}}
  await sendExport('test',1,'sample.png',new Blob(['test']),true,request,controller.signal).catch(()=>{})
  assert.equal(calls.length,1,'400 photo fallback drops the task signal and uploads after cancellation')
})

test('H: steering must preserve separately queued requests',async t=>{
  const f=bridgeFixture(t);await f.msg('/new task');void f.msg('original');await tick();await f.msg('/ask separate task');await f.msg('correction');await tick()
  assert.ok(f.store.read('jobs').queue.some(j=>j.request==='separate task'),'Steering calls Stop and silently removes explicitly queued work')
})

test('I: paused work must be labelled Paused rather than Blocked',async t=>{
  const f=bridgeFixture(t);await f.msg('/new task');void f.msg('original');await tick();await f.msg('/pause');await tick();await f.msg('/queue')
  assert.match(f.sent.at(-1).text,/Paused/,'Held jobs are reported as an account/settings failure')
})

test('J: slow reasoning lookup must not apply old settings after changing providers',async t=>{
  let resolveModels
  const f=bridgeFixture(t,{svc:{models:()=>new Promise(r=>{resolveModels=r}),native:{claude:{models:['claude-test'],driver:'claude',label:'Claude Code'}}}})
  await f.msg('/new task')
  const setting=f.msg('/effort high');await tick();await f.msg('/provider claude')
  resolveModels([{name:'base',efforts:['high']}]);await setting
  const s=f.store.read(room).list[0]
  assert.equal(s.provider,'claude')
  assert.equal(s.effort,undefined,'Old Codex setting resolves later and mutates the newly selected provider session')
})

test('K: Stop must cancel an outstanding task approval',async t=>{
  const f=bridgeFixture(t);await f.msg('/new approval')
  const state=f.store.read(room);state.list[0].permission='ask';f.store.write(room,state)
  await f.msg('edit a file')
  const grant=f.sent.at(-1).keys[0][0].callback_data
  await f.msg('/stop')
  void f.msg(grant,{callback:true});await tick()
  assert.equal(f.runs.length,0,'An old Allow once button still starts work after Stop reports nothing running')
})

test('L: one paused task must not block unrelated new work after restart',async t=>{
  const f=bridgeFixture(t);await f.msg('/new paused');void f.msg('task');await tick();await f.msg('/pause');await tick()
  const store=sessions(':memory:');store.write(room,f.store.read(room));store.write('jobs',f.store.read('jobs'))
  const runs=[],replies=[]
  const handle=bridge({owner:1,me:{id:2,username:'demo'},store,mode:'workspace-write',svc:f.svc,send:async(_,s)=>replies.push(s),run:async turn=>{runs.push(turn);return 'done'}})
  await handle({...message,text:'/new other'})
  await handle({...message,text:'independent task'})
  store.close()
  assert.equal(runs.length,1,'Persisted manual pause becomes a global recovery lock on all new work')
})

test('steering runs before separately queued work without dropping either request',async t=>{
  const f=bridgeFixture(t)
  await f.msg('/new task');void f.msg('original');await tick()
  await f.msg('/ask separate');await f.msg('correction');await tick()
  assert.match(f.runs[1].turn.request,/original[\s\S]*correction/)
  f.runs[1].resolve('updated result');await tick()
  assert.equal(f.runs[2].turn.request,'separate')
})
test('stale Stop controls retire their card without cancelling a new task',async t=>{
  const f=bridgeFixture(t)
  await f.msg('/new task');void f.msg('running');await tick()
  await f.msg('/stop expired-token',{callback:true,message_id:99})
  assert.equal(f.runs[0].turn.signal.aborted,false)
  assert.match(f.sent.at(-1).text,/no longer running/)
})
test('recovered waiting work does not block another conversation',async t=>{
  const f=bridgeFixture(t)
  await f.msg('/new prior')
  f.store.write('jobs',{queue:[{room,n:1,profile:'owner',direct:true,message,request:'saved',files:[],context:{}}]})
  const runs=[]
  const handle=bridge({owner:1,me:{id:2,username:'demo'},store:f.store,mode:'workspace-write',svc:f.svc,send:async()=>{},run:async task=>{runs.push(task);return 'done'}})
  await handle({...message,text:'/new unrelated'})
  await handle({...message,text:'new work'})
  assert.deepEqual(runs.map(task=>task.request),['new work'])
  assert.equal(f.store.read('jobs').queue[0].request,'saved')
  handle.shutdown()
})
test('session name and settings survive both worker thread saves and completion',async t=>{
  const f=queueFixture(t);f.add();const done=f.queue.pump()
  const before=f.store.read(room),changed=structuredClone(before)
  Object.assign(changed.list[0],{name:'New name',effort:'high'})
  f.store.saveChanges(room,before,changed)
  f.runs[0].turn.save('thread-id');f.runs[0].resolve('answer');await done
  const session=f.store.read(room).list[0]
  assert.equal(session.name,'New name');assert.equal(session.effort,'high')
  assert.equal(session.id,'thread-id');assert.equal(session.handoff.answer,'answer')
})

test('a request added while paused is acknowledged and stays held until Resume',async t=>{
  const f=bridgeFixture(t)
  await f.msg('/new task');void f.msg('original');await tick()
  await f.msg('/pause');await tick()
  await f.msg('/ask next task')
  assert.match(f.sent.at(-1).text,/Saved.*paused/)
  const resume=f.sent.at(-1).keys[0][0].callback_data
  assert.match(resume,/^\/resume [a-f0-9]+$/)
  assert.equal(f.runs.length,1)
  assert.ok(f.store.read('jobs').queue.every(j=>j.held))
  await f.msg(resume,{callback:true});await tick()
  assert.equal(f.runs.length,2)
})

test('clearing a paused request retires its saved Resume card',async t=>{
  const edits=[]
  const f=queueFixture(t,{send:async (...args)=>edits.push(args),progress:()=>({prepare:(answer,keys)=>({answer,keys,editId:42})})})
  f.add();void f.queue.pump();f.queue.pause(room,1);await tick()
  assert.ok(f.queue.jobs[0].pausedCard)
  f.queue.clear(()=>true);await tick()
  assert.equal(edits.at(-1)[3],42)
  assert.match(edits.at(-1)[1],/Stopped/)
  assert.equal(edits.at(-1)[2],undefined)
  assert.equal(f.queue.jobs.length,0)
})

test('default reasoning remains editable after selecting an account before creating a session',async t=>{
  const f=bridgeFixture(t)
  await f.msg('/account main')
  await f.msg('/effort high')
  assert.equal(f.store.read(room).effort,'high')
  await f.msg('/new task')
  assert.equal(f.store.read(room).list[0].effort,'high')
})

test('late progress completion restores the final answer rather than overwriting it', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] })
  let displayed, release
  const view = telegram(async (method, payload) => {
    if (method === 'editMessageText' && payload.text.includes('Working'))
      return new Promise(resolve => { release = () => { displayed = payload; resolve({ message_id: 1 }) } })
    displayed = payload
    return { message_id: 1 }
  }).progress(message, 1)
  await tick(); t.mock.timers.tick(4000); await tick()
  await view.finish('The completed result')
  release(); await tick(); await tick()
  assert.match(displayed.text, /The completed result/)
  assert.deepEqual(displayed.reply_markup.inline_keyboard, [])
})

test('late progress repair never resends pages of a long final answer', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] })
  let release, posts = 0
  const cards = new Map()
  const view = telegram(async (method, payload) => {
    if (method === 'editMessageText' && payload.text.includes('Working'))
      return new Promise(resolve => { release = () => { cards.set(1, payload); resolve({ message_id: 1 }) } })
    const id = method === 'sendMessage' ? ++posts : payload.message_id
    cards.set(id, payload)
    return { message_id: id }
  }).progress(message, 1)
  await tick(); t.mock.timers.tick(4000); await tick()
  await view.finish('Completed result. '.repeat(500), [[{ text: 'Menu', callback_data: '/menu' }]])
  const count = posts
  assert.ok(count > 1)
  release(); await tick(); await tick()
  assert.equal(posts, count)
  assert.match(cards.get(1).text, /Completed result/)
  assert.deepEqual(cards.get(1).reply_markup.inline_keyboard, [])
  assert.equal(cards.get(count).reply_markup.inline_keyboard[0][0].text, 'Menu')
})
