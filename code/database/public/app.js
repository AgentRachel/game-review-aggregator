const el=id=>document.getElementById(id);
const base=(window.GAME_SEARCH_API||'').replace(/\/$/,'');
let page=1, generation=0, timer, pending;
async function get(path,signal){
 if(!base && location.hostname.endsWith('.github.io'))throw Error('Set the hosted search API address in config.js.');
 const r=await fetch(base+path,{signal});if(!r.ok)throw Error('Search is unavailable. Check the API and database connection.');
 return r.json();
}
function element(tag,text){const e=document.createElement(tag);e.textContent=text;return e;}
function card(g){
 const c=document.createElement('article');
 if(/^https?:\/\//i.test(g.image_url||'')){const img=document.createElement('img');img.alt='';img.loading='lazy';img.src=g.image_url;img.onerror=()=>img.remove();c.append(img);}
 const title=element('h2',''), link=element('a',g.title);
 link.href=(base || '.')+'/game.html?id='+encodeURIComponent(g.id);
 title.append(link);c.append(title);
 if(g.description)c.append(element('p',g.description));
 const tags=[g.genres.join(', '),g.platforms.join(', ')].filter(Boolean);
 if(tags.length)c.append(element('p',tags.join(' · ')));
 const score=element('p',g.rating==null?'No community ratings':g.rating+' / 10 · '+g.reviews+' published '+(Number(g.reviews)===1?'review':'reviews'));
 score.className='score';c.append(score);return c;
}
async function render(){
 const current=++generation;pending?.abort();pending=new AbortController();
 el('prev').disabled=el('next').disabled=true;el('status').textContent='Searching…';
 const params=new URLSearchParams({page:String(page)});
 for(const key of ['q','genre','platform','minRating'])if(el(key).value)params.set(key,el(key).value);
 try{
  const data=await get('/api/games/search?'+params,pending.signal);if(current!==generation)return;
  el('results').replaceChildren(...data.games.map(card));
  el('status').textContent=data.games.length?'Page '+page+' · '+data.games.length+' '+(data.games.length===1?'game':'games'):'No matching games.';
  el('prev').disabled=page<=1;el('next').disabled=!data.hasMore;
 }catch(e){if(current===generation){el('results').replaceChildren();el('status').textContent=e.message;el('prev').disabled=page<=1;}}
}
function changed(){clearTimeout(timer);++generation;pending?.abort();page=1;timer=setTimeout(render,160);}
el('filters').oninput=changed;el('filters').onsubmit=e=>{e.preventDefault();clearTimeout(timer);page=1;render();};el('filters').onreset=changed;
el('prev').onclick=()=>{if(page>1){page--;render();}};el('next').onclick=()=>{page++;render();};
async function init(){
 try{const opts=await get('/api/search/filters');
 for(const [id,rows] of [['genre',opts.genres],['platform',opts.platforms]])for(const r of rows)el(id).add(new Option(r.name,r.id));
 await render();}catch(e){el('status').textContent=e.message;}
}
init();
