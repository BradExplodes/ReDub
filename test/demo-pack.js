// Makes a small cartoon dub pack, so tests and pictures don't need anyone else's footage.
// Usage: node test/demo-pack.js [folder to make it in]   (test/output/demo unless you say otherwise)
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import ffmpeg from 'ffmpeg-static';
import { chromium } from 'playwright-core';

const root = path.resolve(process.argv[2] ?? path.join(import.meta.dirname, 'output', 'demo'));
const dir = path.join(root, 'Moonlight Bakery');
const tmp = path.join(root, '.frames');
for (const folder of [dir, tmp]) {
  await fs.rm(folder, { recursive: true, force: true });
  await fs.mkdir(folder, { recursive: true });
}
const lines=[['Moon','Is that fresh bread I smell?'],['Owl','You can smell it from up there?'],['Bun','Please don’t eat me!'],['Cloud','I only came in for a coffee.'],['Moon','One bite. A small one.'],['Bun','You’re the size of a moon!'],['Owl','He has a point.'],['Cloud','So… no coffee, then?']];
const b=await chromium.launch({channel:'msedge'}); const p=await b.newPage();
await p.setContent('<canvas width=960 height=540></canvas>');
await p.evaluate(()=>{
 const c=document.querySelector('canvas'),x=c.getContext('2d');
 const circ=(a,b,r,f)=>{x.fillStyle=f;x.beginPath();x.arc(a,b,r,0,7);x.fill()};
 const ell=(a,b,r,s,f)=>{x.fillStyle=f;x.beginPath();x.ellipse(a,b,r,s,0,0,7);x.fill()};
 const face=(a,b,s,t,talk)=>{for(const d of[-1,1]){ell(a+d*34*s,b,13*s,17*s,'#2b2145');circ(a+d*34*s-4*s,b-6*s,4.5*s,'#fff');ell(a+d*62*s,b+24*s,14*s,8*s,'#ff7f8c88')}
  if(talk)ell(a,b+34*s,16*s,(7+9*Math.abs(Math.sin(t*11)))*s,'#7c2440');else{x.strokeStyle='#2b2145';x.lineWidth=5*s;x.lineCap='round';x.beginPath();x.arc(a,b+20*s,17*s,.35,2.8);x.stroke()}};
 const who={
  Moon(t,k){const g=x.createRadialGradient(430,220,20,480,270,230);g.addColorStop(0,'#fffbe0');g.addColorStop(1,'#ffd56b');circ(480,270,250,'#ffe9a022');circ(480,270,190,g);circ(370,190,24,'#f1c25c88');circ(590,350,32,'#f1c25c88');circ(585,170,15,'#f1c25c88');face(480,265,1.5,t,k)},
  Owl(t,k){ell(480,330,150,185,'#8a5a3c');ell(480,390,95,115,'#e9c79b');x.fillStyle='#8a5a3c';for(const d of[-1,1]){x.beginPath();x.moveTo(480+d*140,110);x.lineTo(480+d*40,190);x.lineTo(480+d*140,260);x.fill();circ(480+d*58,245,56,'#fff3dc');circ(480+d*52,248,25,'#2b2145');circ(480+d*52-8,239,8,'#fff');ell(480+d*150,350,32,95,'#6f4429')}x.fillStyle='#ffab3d';x.beginPath();x.moveTo(456,285);x.lineTo(504,285);x.lineTo(480,k?330+8*Math.sin(t*11):322);x.fill()},
  Bun(t,k){ell(480,455,250,30,'#0003');ell(480,340,225,135,'#d98b3f');ell(480,315,212,112,'#f2b263');x.strokeStyle='#fbd9a0';x.lineWidth=15;x.lineCap='round';for(const d of[-90,0,90]){x.beginPath();x.moveTo(480+d-24,238);x.lineTo(480+d+24,262);x.stroke()}face(480,335,1.35,t,k)},
  Cloud(t,k){for(const[a,b,r]of[[350,320,90],[450,250,115],[570,270,105],[640,335,80],[480,340,115]])circ(a,b+8,r,'#b9d3f3');for(const[a,b,r]of[[350,310,88],[450,240,113],[570,260,103],[640,325,78],[480,330,113]])circ(a,b,r,'#f6fbff');face(485,295,1.35,t,k)}};
 window.draw=(name,t,k)=>{const sky={Moon:['#241b57','#6a4bb0'],Owl:['#17405c','#3f9c98'],Bun:['#8e3a52','#f3a35f'],Cloud:['#2f5cb0','#8fc7f5']}[name];const g=x.createLinearGradient(0,0,0,540);g.addColorStop(0,sky[0]);g.addColorStop(1,sky[1]);x.fillStyle=g;x.fillRect(0,0,960,540);
  for(let i=0;i<50;i++)circ((i*197)%960,(i*89)%430,1.2+(i%3),`rgba(255,255,255,${.35+.3*Math.sin(t*2+i)})`);
  if(name==='Bun'||name==='Owl'){x.fillStyle='#4a2a3a';x.fillRect(0,450,960,90);x.fillStyle='#6b3f4a';x.fillRect(0,450,960,14)}
  x.save();x.translate(0,Math.sin(t*3)*7);who[name](t,k);x.restore();return c.toDataURL('image/png').split(',')[1]}});
let n=0;
for(let i=0;i<lines.length;i++)for(let f=0;f<20;f++){const t=i*2+f/10;await fs.writeFile(path.join(tmp,String(n++).padStart(4,'0')+'.png'),Buffer.from(await p.evaluate(a=>draw(...a),[lines[i][0],t,f>2&&f<17]),'base64'))}
for(let i=0;i<lines.length;i++){const id=`0${i+1}_${lines[i][0]}`;await fs.copyFile(path.join(tmp,String(i*20+8).padStart(4,'0')+'.png'),path.join(dir,id+'.png'));
 const f={Moon:130,Owl:210,Bun:390,Cloud:170}[lines[i][0]];
 execFileSync(ffmpeg,['-v','error','-y','-f','lavfi','-i',`aevalsrc='0.5*sin(2*PI*${f}*t+3*sin(2*PI*5*t))*pow(abs(sin(2*PI*${1.6+i%3*.4}*t)),0.7)*(0.6+0.4*sin(2*PI*0.9*t))':d=1.4`,path.join(dir,id+'.mp3')]);
 await fs.writeFile(path.join(dir,id+'.txt'),`[data]\ncaption="${lines[i][1]}"\nimage="${id}.png"\ndub_timestamps=[${(i*2+.3).toFixed(1)}]\ndub_characters=["${lines[i][0]}"]\n`)}
await fs.copyFile(path.join(dir,'01_Moon.png'),path.join(dir,'icon.png'));
await fs.writeFile(path.join(dir,'_pack_info.ini'),'[data]\ntitle="Moonlight Bakery"\nicon="icon.png"\n');
execFileSync(ffmpeg,['-v','error','-y','-framerate','10','-i',path.join(tmp,'%04d.png'),'-f','lavfi','-i','anullsrc=r=44100:cl=stereo','-shortest','-r','20','-c:v','libtheora','-q:v','8','-c:a','libvorbis',path.join(dir,'dub_video.ogv')]);
await b.close(); await fs.rm(tmp,{recursive:true,force:true});
