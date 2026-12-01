import { randomUUID } from 'node:crypto';
import type { RequestHandler } from 'express';
import { db } from '../db.js';

// Only known static route groups are persisted; no raw URL, query, body,
// headers, credentials, stack trace, IP address or user-provided error message.
const groups = new Set(['auth','admin','organization','department-lead','resources','assignments','approvals','transfers','inventory','licenses','maintenance','audit','overview','notifications']);
const methods = new Set(['GET','POST','PUT','PATCH','DELETE','HEAD','OPTIONS']);
export const diagnosticObserver: RequestHandler = (req,res,next) => {
  const start=performance.now();
  const requestId=randomUUID();
  res.setHeader('X-Request-ID',requestId);
  const part=req.path.split('/')[3] ?? '';
  const group=groups.has(part)?part:'other';
  const method=methods.has(req.method)?req.method:'OTHER';
  const isApi=req.path.startsWith('/api/v1/');
  res.once('finish',()=>{
    if(!isApi)return;
    const durationMs=Math.min(2147483647,Math.max(0,Math.round(performance.now()-start)));
    const statusCode=res.statusCode;
    const critical=statusCode>=500;
    const slow=statusCode>=200&&statusCode<400&&durationMs>=2000&&group!=='audit'&&group!=='notifications';
    if(!critical&&!slow)return;
    void db.diagnosticEvent.create({data:{requestId,service:'API',operation:method+' /api/v1/'+group,
      errorCode:critical?'HTTP_'+statusCode:'SLOW_REQUEST',severity:critical?'Critical':'Warning',statusCode,durationMs}})
      .catch(()=>console.error('Diagnostic persistence unavailable; request ID:',requestId));
  });
  next();
};
