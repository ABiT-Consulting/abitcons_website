import {spawn} from 'node:child_process';
import {StringDecoder} from 'node:string_decoder';
import {fileURLToPath} from 'node:url';
import {dirname,join} from 'node:path';

const ROOT=dirname(fileURLToPath(import.meta.url));
const PYTHON='/srv/abit-dev-linux/abit-ai/venv/bin/python';
const SCRIPT=join(ROOT,'scripts','transcribe-speech.py');
const MAX_BYTES=2*1024*1024;
let inFlight=0;
const inFlightUsers=new Set();
const lastByUser=new Map();
const fail=(status,message)=>{const e=new Error(message);e.status=status;throw e};
export async function readSpeechAudio(req){
  const type=String(req.headers['content-type']||'').split(';')[0].trim();
  if(!['audio/webm','audio/ogg','audio/mp4'].includes(type))fail(415,'Supported microphone audio is WebM, Ogg or MP4.');
  const size=Number(req.headers['content-length']||0);
  if(size>MAX_BYTES)fail(413,'Audio segment exceeds 2 MB. Check recording quality.');
  const chunks=[];let total=0;
  for await(const chunk of req){total+=chunk.length;if(total>MAX_BYTES)fail(413,'Voice clip exceeded 2 MB.');chunks.push(chunk)}
  if(total<128)fail(400,'Microphone recording is empty.');
  return Buffer.concat(chunks,total);
}
export async function transcribeSpeech(ctx,audio,language='en-US',executor=spawn){
  if(!ctx?.user)fail(401,'Sign in before speaking.');
  if(!['en-US','ur-PK'].includes(language))fail(400,'Unsupported recognition language.');
  if(!Buffer.isBuffer(audio)||audio.length<128||audio.length>MAX_BYTES)fail(400,'Invalid microphone recording.');
  if(inFlight>=2||inFlightUsers.has(ctx.user))
    fail(429,'A speech segment is already being processed. Wait for recognition to finish.');
  const now=Date.now(),previous=lastByUser.get(ctx.user)||0;
  // Consecutive chunks from one long tap-to-stop recording are transcribed
  // sequentially. Keep a short request burst guard without rejecting the
  // final partial chunk stopped seconds after the preceding 18s segment.
  if(now-previous<500)fail(429,'Voice is processing. Retry in a moment.');
  if(lastByUser.size>1000)for(const [id,time] of lastByUser){if(now-time>180000)lastByUser.delete(id)}
  lastByUser.set(ctx.user,now);inFlight++;inFlightUsers.add(ctx.user);
  try{return await new Promise((resolve,reject)=>{
    let finished=false,output='',errOutput='';
    const decoder=new StringDecoder('utf8');
    const child=executor(PYTHON,[SCRIPT,language],{stdio:['pipe','pipe','pipe'],env:{...process.env,HF_HUB_OFFLINE:'1',TRANSFORMERS_OFFLINE:'1'}});
    const timeout=setTimeout(()=>child.kill('SIGKILL'),48000);
    const done=(error,result)=>{if(finished)return;finished=true;clearTimeout(timeout);if(error)reject(error);else resolve(result)};
    child.stdout.on('data',chunk=>{output+=decoder.write(chunk);if(output.length>50000)child.kill('SIGKILL');});
    child.stderr.on('data',chunk=>{if(errOutput.length<1800)errOutput+=chunk.toString('utf8').slice(0,1800);});
    child.on('error',()=>done(Object.assign(Error('Speech processing is temporarily unavailable.'),{status:503})));
    child.on('close',code=>{
      output+=decoder.end();
      if(code!==0){done(Object.assign(Error(code===null?'Speech recognition timed out. Please retry.':'Could not recognize this recording. Check your microphone and try again.'),{status:503}));return;}
      let data;try{data=JSON.parse(output)}catch{}
      if(!data||typeof data.text!=='string'){done(Object.assign(Error('Speech response was invalid.'),{status:502}));return;}
      done(null,{text:data.text.trim().slice(0,12000),language});
    });
    child.stdin.on('error',()=>{});
    child.stdin.end(audio);
  });}finally{inFlight--;inFlightUsers.delete(ctx.user);}
}
