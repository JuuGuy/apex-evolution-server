// APEX EVOLUTION authoritative-ish WebSocket server. Pure Node, zero dependencies.
// Bots fill the arena to TARGET_POP so the lobby is never empty.
// Run: node server.js   (PORT env, default 8080). Health: GET /
const http = require('http');
const crypto = require('crypto');

const PORT = process.env.PORT || 8080;
const ARENA = 4200, TARGET_POP = 16, ORB_COUNT = 650;
const XP_REQ = [0,30,70,130,210,320,470,660,900,1200,1600,2100,2750,3550,4550,5800,7350,9250,11600,14500];
const HP = [100,115,130,150,175,205,240,265,305,345,390,445,505,600,700,810,940,1080,1250,1500];
const DMG = [12,14,17,20,24,28,33,38,44,50,57,65,74,85,97,110,125,142,162,190];
const SPD = [235,242,250,252,255,258,258,268,262,266,268,266,272,258,256,262,260,272,280,288];
const NAMES = ['Rex','Mira','Korg','Zara','Bram','Luna','Odin','Vex','Nia','Tor','Sable','Rook','Ivy','Grim','Asha','Fenn'];
const stageOf = xp => { let s = 0; XP_REQ.forEach((v,i)=>{ if (xp>=v) s=i; }); return s; };
const rnd = (a,b)=>a+Math.random()*(b-a);
const clampArena = v=>Math.max(50,Math.min(ARENA-50,v));

let nextId = 1, nextOrb = 1;
const players = new Map(); // id -> entity (human or bot)
const orbs = new Map();
function spawnOrb(x,y,v){ const id=nextOrb++; orbs.set(id,{id,x:x??rnd(120,ARENA-120),y:y??rnd(120,ARENA-120),v:v??[5,5,5,10,10,20][Math.floor(Math.random()*6)]}); }
for (let i=0;i<ORB_COUNT;i++) spawnOrb();

function makeEntity(name, bot, ws){
  const e = { id: nextId++, name, bot, ws: ws||null, x:rnd(300,ARENA-300), y:rnd(300,ARENA-300),
    face:rnd(0,6.28), xp: bot?Math.pow(Math.random(),2.2)*2600:0, hp:100, dead:false, swing:0,
    cd:0, think:0, tx:0, ty:0, respawn:0 };
  e.stage = stageOf(e.xp); e.hp = HP[e.stage];
  players.set(e.id, e); return e;
}
function fillBots(){
  let bots = [...players.values()].filter(p=>p.bot).length;
  while (players.size < TARGET_POP) { makeEntity(NAMES[bots++ % NAMES.length], true); }
  // humans arriving push bots out to keep pop sane
  while (players.size > TARGET_POP + 8) {
    const bot = [...players.values()].find(p=>p.bot);
    if (!bot) break; players.delete(bot.id);
  }
}
fillBots();

function send(ws, obj){
  if (!ws || ws.destroyed) return;
  const data = Buffer.from(JSON.stringify(obj));
  let head;
  if (data.length < 126) { head = Buffer.from([0x81, data.length]); }
  else if (data.length < 65536) { head = Buffer.alloc(4); head[0]=0x81; head[1]=126; head.writeUInt16BE(data.length,2); }
  else { head = Buffer.alloc(10); head[0]=0x81; head[1]=127; head.writeBigUInt64BE(BigInt(data.length),2); }
  try { ws.write(Buffer.concat([head, data])); } catch(e){}
}
function broadcast(obj){ for (const p of players.values()) if (!p.bot) send(p.ws, obj); }

function damage(atk, vic, amt){
  if (vic.dead) return;
  vic.hp -= amt;
  const dx=vic.x-atk.x, dy=vic.y-atk.y, d=Math.hypot(dx,dy)||1;
  vic.x=clampArena(vic.x+dx/d*26); vic.y=clampArena(vic.y+dy/d*26);
  if (vic.hp<=0){
    vic.dead=true; vic.respawn=3;
    const drop=Math.floor(vic.xp*0.45)+25;
    // Cap total orbs: uncapped death drops grew the live arena to 2846 orbs / ~104KB snapshots.
    if (orbs.size < ORB_COUNT + 250)
      for(let i=0;i<12;i++) spawnOrb(clampArena(vic.x+rnd(-90,90)), clampArena(vic.y+rnd(-90,90)), Math.max(5,Math.floor(drop/12)));
    atk.xp += 40 + vic.stage*18; atk.stage = stageOf(atk.xp);
    broadcast({t:'feed', msg:`${atk.name} slew ${vic.name}`});
    broadcast({t:'kill', by:atk.id, victim:vic.id});
  }
}
function attack(c){
  if (c.cd>0 || c.dead) return;
  c.cd=0.42; c.swing=1;
  const reach = 105*(0.82+c.stage*0.06)+64;
  for (const o of players.values()){
    if (o===c || o.dead) continue;
    const dx=o.x-c.x, dy=o.y-c.y;
    if (Math.hypot(dx,dy)<reach && Math.abs(Math.atan2(Math.sin(Math.atan2(dy,dx)-c.face),Math.cos(Math.atan2(dy,dx)-c.face)))<1.15)
      damage(c,o,DMG[c.stage]*rnd(0.85,1.2));
  }
}

// bot AI + regen + respawn, 10 Hz
setInterval(()=>{
  const dt=0.1;
  for (const c of players.values()){
    c.cd=Math.max(0,c.cd-dt); c.swing=Math.max(0,c.swing-dt*3.2);
    if (c.dead){
      c.respawn-=dt;
      if (c.respawn<=0){ c.dead=false; c.xp*=0.35; c.stage=stageOf(c.xp); c.hp=HP[c.stage]; c.x=rnd(200,ARENA-200); c.y=rnd(200,ARENA-200); }
      continue;
    }
    c.hp=Math.min(HP[c.stage], c.hp+dt*1.1);
    if (!c.bot) continue;
    c.think-=dt;
    if (c.think<=0){
      c.think=rnd(0.3,0.7);
      let bd=1e18, bp=null;
      for (const o of orbs.values()){ const d=(o.x-c.x)**2+(o.y-c.y)**2; if(d<bd){bd=d;bp=o;} }
      if (bp){ c.tx=bp.x; c.ty=bp.y; }
      for (const o of players.values()){
        if (o===c||o.dead) continue;
        const d=Math.hypot(o.x-c.x,o.y-c.y);
        if (d<420 && o.stage<=c.stage+1){ c.tx=o.x; c.ty=o.y; }
        if (d<300 && o.stage>c.stage+2){ c.tx=c.x+(c.x-o.x); c.ty=c.y+(c.y-o.y); }
      }
    }
    const dx=c.tx-c.x, dy=c.ty-c.y, d=Math.hypot(dx,dy);
    if (d>24){
      c.face=Math.atan2(dy,dx);
      c.x=clampArena(c.x+dx/d*SPD[c.stage]*0.92*dt);
      c.y=clampArena(c.y+dy/d*SPD[c.stage]*0.92*dt);
    }
    for (const o of players.values()){
      if (o!==c && !o.dead && Math.hypot(o.x-c.x,o.y-c.y)<125){ c.face=Math.atan2(o.y-c.y,o.x-c.x); attack(c); break; }
    }
    // bots eat orbs
    for (const o of [...orbs.values()]){
      if (Math.hypot(o.x-c.x,o.y-c.y)<52){ c.xp+=o.v; c.stage=stageOf(c.xp); orbs.delete(o.id); spawnOrb(); }
    }
  }
},100);

// snapshots 12 Hz
setInterval(()=>{
  const snap={ t:'snap',
    players:[...players.values()].map(p=>({id:p.id,name:p.name,bot:p.bot,x:Math.round(p.x),y:Math.round(p.y),
      face:+p.face.toFixed(2),xp:Math.round(p.xp),hp:Math.round(p.hp),dead:p.dead,swing:+p.swing.toFixed(2)})),
    orbs:[...orbs.values()].map(o=>({id:o.id,x:Math.round(o.x),y:Math.round(o.y),v:o.v})) };
  broadcast(snap);
},84);

const server = http.createServer((req,res)=>{
  res.writeHead(200,{'Content-Type':'text/plain'});
  res.end(`APEX EVOLUTION server OK - ${players.size} in arena (${[...players.values()].filter(p=>!p.bot).length} humans)\n`);
});
server.on('upgrade',(req,socket)=>{
  const key=req.headers['sec-websocket-key'];
  if(!key){ socket.destroy(); return; }
  const accept=crypto.createHash('sha1').update(key+'258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: '+accept+'\r\n\r\n');
  let me=null, buf=Buffer.alloc(0);
  socket.on('data',chunk=>{
    buf=Buffer.concat([buf,chunk]);
    while(buf.length>=2){
      const op=buf[0]&0x0f; let len=buf[1]&0x7f; const masked=buf[1]&0x80; let off=2;
      if(len===126){ if(buf.length<4) return; len=buf.readUInt16BE(2); off=4; }
      else if(len===127){ if(buf.length<10) return; len=Number(buf.readBigUInt64BE(2)); off=10; }
      const maskOff=off; if(masked) off+=4;
      if(buf.length<off+len) return;
      let payload=buf.slice(off,off+len);
      if(masked){ const m=buf.slice(maskOff,maskOff+4); payload=Buffer.from(payload.map((b,i)=>b^m[i%4])); }
      buf=buf.slice(off+len);
      if(op===8){ socket.end(); return; }
      if(op===9){ socket.write(Buffer.from([0x8a,0])); continue; }
      if(op!==1) continue;
      let d; try{ d=JSON.parse(payload.toString()); }catch(e){ continue; }
      if(d.t==='join' && !me){
        me=makeEntity(String(d.name||'YOU').slice(0,16), false, socket);
        send(socket,{t:'welcome',id:me.id});
        broadcast({t:'feed',msg:me.name+' joined the arena'});
        fillBots();
      } else if(me && d.t==='state' && !me.dead){
        // clamp movement speed server-side (anti-teleport)
        const nx=clampArena(+d.x||me.x), ny=clampArena(+d.y||me.y);
        const dist=Math.hypot(nx-me.x,ny-me.y), maxStep=SPD[me.stage]*0.35+220;
        if(dist<=maxStep){ me.x=nx; me.y=ny; }
        me.face=+d.face||0; if(+d.swing>0) me.swing=1;
      } else if(me && d.t==='hit'){
        const target=players.get(+d.target);
        if(target && Math.hypot(target.x-me.x,target.y-me.y)<260) attack(me);
      } else if(me && d.t==='orb'){
        const o=orbs.get(+d.id);
        if(o && Math.hypot(o.x-me.x,o.y-me.y)<110){
          me.xp+=o.v; const ns=stageOf(me.xp);
          if(ns>me.stage){ me.stage=ns; me.hp=HP[ns]; }
          orbs.delete(o.id); spawnOrb();
        }
      }
    }
  });
  const leave=()=>{ if(me){ players.delete(me.id); broadcast({t:'feed',msg:me.name+' left'}); fillBots(); me=null; } };
  socket.on('close',leave); socket.on('error',leave);
});
server.listen(PORT,()=>console.log('APEX EVOLUTION server on :'+PORT));
