// Real Chrome + real Firebase Web SDK. Only the Identity Toolkit transport is
// simulated locally; synthetic config and accounts never reach Firebase.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {createServer} from 'node:http';
import {spawn} from 'node:child_process';
import {mkdtemp} from 'node:fs/promises';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
const require=createRequire(new URL('../../package.json',import.meta.url));
const {build}=require('esbuild');
const root=resolve(fileURLToPath(new URL('../..',import.meta.url)));
const chrome=process.env.P01_TEST_CHROME??'C:/Program Files/Google/Chrome/Application/chrome.exe';
const uid=email=>email==='doctor-a@example.test'?'synthetic-doctor-a':'synthetic-doctor-b';
const jwt=(id,email)=>{
  const now=Math.floor(Date.now()/1000);
  return [Buffer.from(JSON.stringify({alg:'none',typ:'JWT'})).toString('base64url'),
    Buffer.from(JSON.stringify({sub:id,user_id:id,email,aud:'demo-clinic-tab-isolation',
      iss:'https://securetoken.google.com/demo-clinic-tab-isolation',iat:now,auth_time:now,exp:now+3600,
      firebase:{sign_in_provider:'password'}})).toString('base64url'),'synthetic'].join('.');
};
async function debuggerClient(url){
  const socket=new WebSocket(url),pending=new Map();let sequence=0;
  await new Promise((resolve,reject)=>{socket.onopen=resolve;socket.onerror=reject;});
  socket.onmessage=event=>{
    const message=JSON.parse(event.data),wait=pending.get(message.id);
    if(wait){pending.delete(message.id);clearTimeout(wait.timer);message.error?wait.reject(Error(message.error.message)):wait.resolve(message.result);}
  };
  socket.onclose=()=>{
    for(const wait of pending.values()){clearTimeout(wait.timer);wait.reject(Error('CDP connection closed'));}
    pending.clear();
  };
  const send=(method,params={},sessionId)=>new Promise((resolve,reject)=>{
    const id=++sequence;
    pending.set(id,{resolve,reject,timer:setTimeout(()=>{pending.delete(id);reject(Error('CDP command timed out: '+method));},10000)});
    socket.send(JSON.stringify({id,method,params,...(sessionId?{sessionId}:{})}));
  });
  return {send,close:()=>socket.close()};
}

test('real browser tabs keep different staff identities and independent logout while a reload preserves the current tab',{timeout:60000},async t=>{
  const result=await build({stdin:{contents:`
    import '@angular/compiler';
    import {FirebaseService} from './src/app/core/firebase/firebase.service';
    import {connectAuthEmulator,signInWithEmailAndPassword,signOut} from 'firebase/auth';
    const firebase=new FirebaseService();
    connectAuthEmulator(firebase.auth,location.origin,{disableWarnings:true});
    window.harness={ready:firebase.auth.authStateReady(),uid:()=>firebase.auth.currentUser?.uid??null,
      signIn:async email=>(await signInWithEmailAndPassword(firebase.auth,email,'synthetic-password')).user.uid,
      logout:()=>signOut(firebase.auth)};
  `,resolveDir:root,sourcefile:'browser-tab-harness.ts',loader:'ts'},bundle:true,write:false,format:'iife',platform:'browser',target:'es2022',
    tsconfigRaw:{compilerOptions:{experimentalDecorators:true}},logLevel:'silent',plugins:[{name:'synthetic-config-only',setup(builder){
      builder.onResolve({filter:/environments\/environment$/},()=>({path:'synthetic',namespace:'synthetic'}));
      builder.onLoad({filter:/.*/,namespace:'synthetic'},()=>({contents:`export const environment={firebase:{apiKey:'synthetic-only-key',projectId:'demo-clinic-tab-isolation',authDomain:'localhost',storageBucket:'demo-clinic-tab-isolation.invalid'}};`,loader:'ts'}));
    }}]});
  const bundle=result.outputFiles[0].text;
  const server=createServer(async(req,res)=>{
    const url=new URL(req.url,'http://localhost');
    res.setHeader('Access-Control-Allow-Origin','*');res.setHeader('Access-Control-Allow-Headers','*');
    if(req.method==='OPTIONS'){res.writeHead(204);res.end();return;}
    if(url.pathname==='/bundle.js'){res.setHeader('Content-Type','application/javascript');res.end(bundle);return;}
    if(req.method==='GET'&&url.pathname==='/'){res.setHeader('Content-Type','text/html');res.end('<!doctype html><title>Synthetic tab test</title><script src="/bundle.js"></script>');return;}
    let raw='';for await(const chunk of req)raw+=chunk;
    const data=raw?JSON.parse(raw):{};
    res.setHeader('Content-Type','application/json');
    if(url.pathname.endsWith('accounts:signInWithPassword')){
      const id=uid(data.email);res.end(JSON.stringify({localId:id,email:data.email,idToken:jwt(id,data.email),refreshToken:'synthetic-'+id,expiresIn:'3600'}));return;
    }
    if(url.pathname.endsWith('accounts:lookup')){
      const claims=JSON.parse(Buffer.from(data.idToken.split('.')[1],'base64url').toString());
      res.end(JSON.stringify({users:[{localId:claims.sub,email:claims.email,emailVerified:true,createdAt:String(Date.now()),
        lastLoginAt:String(Date.now()),providerUserInfo:[{providerId:'password',email:claims.email,rawId:claims.email}]}]}));return;
    }
    res.writeHead(404);res.end(JSON.stringify({error:{message:'Synthetic endpoint not implemented'}}));
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise(resolve=>{server.closeAllConnections();server.close(resolve);}));
  const origin='http://127.0.0.1:'+server.address().port;
  const profile=await mkdtemp(resolve(root,'tmp/chrome-tab-test-'));
  const processChrome=spawn(chrome,['--headless=new','--no-first-run','--no-default-browser-check','--disable-background-networking',
    '--disable-component-update','--remote-debugging-address=127.0.0.1','--remote-debugging-port=0','--user-data-dir='+profile,'about:blank'],
  {windowsHide:true,stdio:['ignore','ignore','pipe']});
  let cdp;
  t.after(async()=>{
    if(cdp){await cdp.send('Browser.close').catch(()=>undefined);cdp.close();}
    processChrome.kill();
  });
  const endpoint=await new Promise((resolve,reject)=>{
    let output='';const timer=setTimeout(()=>reject(Error('Chrome debugger did not start')),12000);
    processChrome.on('error',error=>{clearTimeout(timer);reject(error);});
    processChrome.stderr.on('data',chunk=>{output+=chunk;const match=output.match(/DevTools listening on (ws:\/\/[^\s]+)/);if(match){clearTimeout(timer);resolve(match[1]);}});
  });
  cdp=await debuggerClient(endpoint);
  const evaluate=async(sessionId,expression)=>{
    const answer=await cdp.send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true},sessionId);
    if(answer.exceptionDetails)throw Error(answer.exceptionDetails.exception?.description??answer.exceptionDetails.text);
    return answer.result?.value;
  };
  const ready=async sessionId=>{
    for(let i=0;i<60;i++){
      if(await evaluate(sessionId,'!!window.harness')){await evaluate(sessionId,'window.harness.ready.then(()=>true)');return;}
      await new Promise(resolve=>setTimeout(resolve,100));
    }
    throw Error('Synthetic Firebase browser page did not initialize');
  };
  const tab=async()=>{
    const {targetId}=await cdp.send('Target.createTarget',{url:origin});
    const {sessionId}=await cdp.send('Target.attachToTarget',{targetId,flatten:true});
    await cdp.send('Runtime.enable',{},sessionId);await ready(sessionId);return sessionId;
  };
  const first=await tab();
  assert.equal(await evaluate(first,'window.harness.uid()'),null);
  await evaluate(first,"window.harness.signIn('doctor-a@example.test')");
  const second=await tab();
  assert.equal(await evaluate(second,'window.harness.uid()'),null,'a new tab must not inherit the Doctor identity');
  await evaluate(second,"window.harness.signIn('doctor-b@example.test')");
  assert.equal(await evaluate(first,'window.harness.uid()'),'synthetic-doctor-a');
  assert.equal(await evaluate(second,'window.harness.uid()'),'synthetic-doctor-b');
  await evaluate(second,'window.harness.logout()');
  assert.equal(await evaluate(first,'window.harness.uid()'),'synthetic-doctor-a','logout in the second tab must not close the first');
  await cdp.send('Page.enable',{},first);await cdp.send('Page.reload',{},first);
  await new Promise(resolve=>setTimeout(resolve,250));await ready(first);
  assert.equal(await evaluate(first,'window.harness.uid()'),'synthetic-doctor-a');
});
