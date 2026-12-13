'use strict';
const MAX_MEDIA=20*1024*1024, MAX_PIXELS=40_000_000;
const MIME={ 'image/png':'.png','image/jpeg':'.jpg','image/webp':'.webp' };
function fail(message,code='schema'){throw Object.assign(new Error(message),{code});}
const crcTable=Uint32Array.from({length:256},(_,i)=>{let c=i;for(let j=0;j<8;j++)c=c&1?0xedb88320^(c>>>1):c>>>1;return c>>>0;});
function crc32(bytes,start,end){let c=0xffffffff;for(let i=start;i<end;i++)c=crcTable[(c^bytes[i])&255]^(c>>>8);return (c^0xffffffff)>>>0;}
function dimensions(width,height){if(!Number.isInteger(width)||!Number.isInteger(height)||width<=0||height<=0||width>32768||height>32768||width*height>MAX_PIXELS)fail('Изображение превышает 40 мегапикселей или имеет неверные размеры','size_limit');}
function inspectImage(bytes,mime){
  if(!Buffer.isBuffer(bytes)||!bytes.length)fail('Пустой файл','bad_request');
  if(bytes.length>MAX_MEDIA)fail('Файл превышает 20 MiB','size_limit');
  if(!Object.hasOwn(MIME,mime))fail('Допустимы только PNG, JPEG, WebP');
  let width,height;
  if(mime==='image/png'){
    const signature=Buffer.from([137,80,78,71,13,10,26,10]);
    if(bytes.length<45||!bytes.subarray(0,8).equals(signature)||bytes.readUInt32BE(8)!==13||bytes.toString('ascii',12,16)!=='IHDR')fail('Некорректный PNG');
    width=bytes.readUInt32BE(16);height=bytes.readUInt32BE(20);dimensions(width,height);
    const allowedDepths={0:[1,2,4,8,16],2:[8,16],3:[1,2,4,8],4:[8,16],6:[8,16]};
    if(!allowedDepths[bytes[25]]?.includes(bytes[24])||bytes[26]!==0||bytes[27]!==0||bytes[28]>1)fail('Некорректный PNG IHDR');
    let offset=8,ended=false,hasData=false,first=true;
    while(offset+12<=bytes.length){
      const length=bytes.readUInt32BE(offset),type=bytes.toString('ascii',offset+4,offset+8);
      if(length>bytes.length-offset-12||!/^[A-Za-z]{4}$/.test(type))fail('Повреждённый PNG');
      if(first&&type!=='IHDR'||!first&&type==='IHDR'||type==='acTL')fail('Некорректный или анимированный PNG');
      if(crc32(bytes,offset+4,offset+8+length)!==bytes.readUInt32BE(offset+8+length))fail('PNG CRC mismatch');
      if(type==='IDAT'&&length)hasData=true;
      offset+=length+12;first=false;
      if(type==='IEND'){if(length!==0||offset!==bytes.length)fail('Некорректный PNG IEND');ended=true;break;}
    }
    if(!ended||!hasData)fail('Неполный PNG');
  }else if(mime==='image/jpeg'){
    if(bytes.length<12||bytes[0]!==255||bytes[1]!==216||bytes.at(-2)!==255||bytes.at(-1)!==217)fail('Некорректный JPEG');
    let p=2,scan=false;
    while(p<bytes.length-2){
      if(bytes[p++]!==255)fail('Повреждённый JPEG');
      while(p<bytes.length&&bytes[p]===255)p++;
      const marker=bytes[p++];
      if(marker===217)break;
      if(marker===216||marker===0||marker>=208&&marker<=215)fail('Некорректный JPEG marker');
      if(p+2>bytes.length)fail('Неполный JPEG');
      const size=bytes.readUInt16BE(p);if(size<2||p+size>bytes.length)fail('Неполный JPEG');
      if([192,193,194,195,197,198,199,201,202,203,205,206,207].includes(marker)){
        if(size<8||width!==undefined)fail('Некорректный JPEG frame');
        height=bytes.readUInt16BE(p+3);width=bytes.readUInt16BE(p+5);
      }
      if(marker===218){if(p+size>=bytes.length-2)fail('Пустой JPEG scan');scan=true;break;}
      p+=size;
    }
    if(!scan)fail('JPEG без изображения');
  }else{
    if(bytes.length<20||bytes.toString('ascii',0,4)!=='RIFF'||bytes.toString('ascii',8,12)!=='WEBP'||bytes.readUInt32LE(4)+8!==bytes.length)fail('Некорректный WebP');
    let p=12,actual=null,extended=null;
    while(p+8<=bytes.length){
      const type=bytes.toString('ascii',p,p+4),size=bytes.readUInt32LE(p+4),start=p+8,end=start+size;
      if(end+(size%2)>bytes.length)fail('Неполный WebP');
      if(type==='ANIM'||type==='ANMF')fail('Анимированные WebP не поддерживаются');
      if(type==='VP8X'){
        if(size!==10||extended||bytes[start]&2)fail('Некорректный или анимированный WebP');
        extended=[1+bytes.readUIntLE(start+4,3),1+bytes.readUIntLE(start+7,3)];
      }else if(type==='VP8 '){
        if(actual||size<10||bytes[start]&1||!bytes.subarray(start+3,start+6).equals(Buffer.from([157,1,42])))fail('Некорректный VP8');
        actual=[bytes.readUInt16LE(start+6)&0x3fff,bytes.readUInt16LE(start+8)&0x3fff];
      }else if(type==='VP8L'){
        if(actual||size<5||bytes[start]!==47)fail('Некорректный VP8L');
        const n=bytes.readUInt32LE(start+1);if(n>>>29)fail('Некорректный VP8L version');
        actual=[(n&0x3fff)+1,((n>>>14)&0x3fff)+1];
      }
      p=end+(size%2);
    }
    if(p!==bytes.length||!actual||extended&&(extended[0]!==actual[0]||extended[1]!==actual[1]))fail('WebP без изображения или размеры не совпадают');
    [width,height]=actual;
  }
  dimensions(width,height);
  return {mime,extension:MIME[mime],width,height,size:bytes.length};
}
const CREDIT_FIELDS=['author','source','license','licenseUrl','changes','origin'];
function validCredit(value){
  return value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).every(k=>CREDIT_FIELDS.includes(k))&&
    Object.entries(value).every(([key,v])=>key==='origin'?['unknown','original','third-party'].includes(v):typeof v==='string'&&v.length<=2048);
}
function credited(value){
  if(!validCredit(value))return false;
  return Boolean(value.author?.trim()&&value.source?.trim()&&value.license?.trim()&&(value.origin!=='third-party'||value.licenseUrl?.trim())&&['original','third-party'].includes(value.origin));
}
module.exports={inspectImage,MAX_MEDIA,MAX_PIXELS,validCredit,credited};
