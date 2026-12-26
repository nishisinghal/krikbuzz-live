import {createClient} from 'redis';
import {randomUUID} from 'node:crypto';

// Redis is transport, not the source of truth. Subscribers replay committed
// balls from the shared database so missed/out-of-order pubsub stays safe.
export async function createBus(url,channel,onEvent){
 if(!url)return {enabled:false,publish(){},async close(){}};
 const source=randomUUID(),publisher=createClient({url,disableOfflineQueue:true,socket:{connectTimeout:5000}}),subscriber=publisher.duplicate({disableOfflineQueue:false});
 for(const c of [publisher,subscriber])c.on('error',e=>console.error('Redis:',e.message));
 try{
  await Promise.all([publisher.connect(),subscriber.connect()]);
  await subscriber.subscribe(channel,raw=>{
   try{const m=JSON.parse(raw);if(m.source!==source&&m.event)onEvent(m.event)}catch(e){console.error('Redis event:',e.message)}
  });
 }catch(e){if(publisher.isOpen)publisher.destroy();if(subscriber.isOpen)subscriber.destroy();throw e;}
 return {
  enabled:true,
  publish(event){if(publisher.isReady)void publisher.publish(channel,JSON.stringify({source,event})).catch(e=>console.error('Redis publish:',e.message));},
  async close(){await Promise.allSettled([publisher.isOpen?publisher.close():null,subscriber.isOpen?subscriber.close():null]);}
 };
}
