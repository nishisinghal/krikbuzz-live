// Two independent Node workers on a shared host/volume. Cluster's round-robin
// listener handles HTTP and WebSocket upgrades; Redis joins both socket hubs.
import cluster from 'node:cluster';
import {fileURLToPath} from 'node:url';
if(!process.env.REDIS_URL){
 await import('./server.js').then(async({createApp})=>{
  const instance=await createApp();const port=Number(process.env.PORT)||3000;
  instance.server.listen(port,'0.0.0.0',()=>console.log('Krikbuzz Live listening on '+port+' (single hub; set REDIS_URL for two hubs)'));
  for(const sig of ['SIGTERM','SIGINT'])process.on(sig,async()=>{await instance.close();process.exit(0)});
 });
}else{
 cluster.schedulingPolicy=cluster.SCHED_RR;
 cluster.setupPrimary({exec:fileURLToPath(new URL('./server.js',import.meta.url))});
 const workers=new Map();
 let stopping=false,secondaryStarted=false;
 function spawn(id){
  const worker=cluster.fork({INSTANCE_ID:'hub-'+id,SIMULATOR_ENABLED:id===1?'1':'0'});
  workers.set(worker.id,id);
  return worker;
 }
 const primary=spawn(1);
 cluster.on('listening',(worker,address)=>{
  const id=workers.get(worker.id);
  console.log('Hub '+id+' listening, port '+address.port);
  if(id===1&&!secondaryStarted){secondaryStarted=true;spawn(2);}
 });
 cluster.on('exit',(worker,code)=>{const id=workers.get(worker.id);workers.delete(worker.id);if(!stopping&&id){console.warn('Hub '+id+' exited ('+code+'); restarting');setTimeout(()=>{if(!stopping)spawn(id)},1000)}});
 for(const sig of ['SIGTERM','SIGINT'])process.on(sig,()=>{if(stopping)return;stopping=true;for(const w of Object.values(cluster.workers))w?.process.kill('SIGTERM');setTimeout(()=>process.exit(0),5000).unref();cluster.disconnect(()=>process.exit(0));});
}
