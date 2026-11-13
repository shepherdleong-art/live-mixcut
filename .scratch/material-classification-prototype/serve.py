"""Loopback-only prototype server with video byte ranges for seeking."""
from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler
from pathlib import Path
import re,os
ROOT=Path(__file__).resolve().parent
class Handler(SimpleHTTPRequestHandler):
 def __init__(self,*args,**kwargs):super().__init__(*args,directory=str(ROOT),**kwargs)
 def send_head(self):
  self.remaining=None
  requested=self.headers.get('Range')
  target=Path(self.translate_path(self.path))
  if not requested or not target.is_file():return super().send_head()
  match=re.fullmatch(r'bytes=(\d*)-(\d*)',requested)
  size=target.stat().st_size
  if not match or not any(match.groups()):self.send_error(416);return None
  first,last=match.groups()
  start=int(first) if first else max(0,size-int(last))
  end=min(int(last),size-1) if first and last else size-1
  if start>=size or end<start:
   self.send_response(416);self.send_header('Content-Range',f'bytes */{size}');self.end_headers();return None
  stream=target.open('rb');stream.seek(start);self.remaining=end-start+1
  self.send_response(206);self.send_header('Content-Type',self.guess_type(str(target)))
  self.send_header('Content-Range',f'bytes {start}-{end}/{size}');self.send_header('Content-Length',str(self.remaining));self.end_headers()
  return stream
 def end_headers(self):
  self.send_header('Accept-Ranges','bytes');self.send_header('Cache-Control','no-store');super().end_headers()
 def copyfile(self,source,output):
  try:
   if self.remaining is None:return super().copyfile(source,output)
   while self.remaining>0:
    chunk=source.read(min(65536,self.remaining))
    if not chunk:break
    output.write(chunk);self.remaining-=len(chunk)
  except (BrokenPipeError,ConnectionResetError):pass
 def log_message(self,*args):pass
if __name__=='__main__':
 print('Prototype: http://127.0.0.1:8767',flush=True)
 ThreadingHTTPServer(('127.0.0.1',8767),Handler).serve_forever()
