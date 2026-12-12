import http from 'node:http';
import {readFile} from 'node:fs/promises';
import {connect} from './db.mjs';
import {filterOptions,parseSearch,searchGames} from './search.mjs';
import {accountSessions} from './account-auth.mjs';
import {accountRoutes} from './accounts.mjs';
import {reviewRoutes} from './reviews.mjs';
const db=connect(process.env.DATABASE_URL);
const sessions=accountSessions(db);
const routeAccount=accountRoutes(db,sessions);
const routeReview=reviewRoutes(db,sessions);
await db.execute('SELECT g.game_id,a.avg_user_rating FROM Games g JOIN GameAggregateRatings a USING(game_id) LIMIT 0');
await filterOptions(db);
try{await db.execute('SELECT u.account_status,s.session_hash,e.event_id FROM Users u JOIN UserSessions s USING(user_id) JOIN AccountEvents e USING(user_id) LIMIT 0');}
catch(e){if(e.code==='ER_NO_SUCH_TABLE'||e.code==='ER_BAD_FIELD_ERROR')throw Error('Account tables are missing. Run account_management_migration.sql once on this database (see README).');throw e;}
const assets={'/':'index.html','/index.html':'index.html','/app.js':'app.js','/config.js':'config.js','/style.css':'style.css',
  '/game.html':'game.html','/game.js':'game.js','/account.html':'account.html','/account.js':'account.js',
  '/admin.html':'admin.html','/admin.js':'admin.js','/nav.js':'nav.js'};
const types={html:'text/html',js:'text/javascript',css:'text/css'};
const server=http.createServer(async(req,res)=>{
  const reply=(status,data)=>{res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});res.end(JSON.stringify(data));};
  try{
    const url=new URL(req.url,'http://localhost');
    if(req.headers.origin && req.headers.origin===process.env.PAGES_ORIGIN)res.setHeader('Access-Control-Allow-Origin',req.headers.origin);
    res.setHeader('Vary','Origin');
    if(await routeAccount(req,res,url,reply))return;
    if(await routeReview(req,res,url,reply))return;
    if(req.method!=='GET')return reply(405,{error:'Use GET.'});
    if(url.pathname==='/account'||url.pathname==='/admin'){res.writeHead(302,{Location:url.pathname+'.html'});return res.end();}
    if(url.pathname==='/api/search/filters')return reply(200,await filterOptions(db));
    if(url.pathname==='/api/games/search')return reply(200,await searchGames(db,parseSearch(url.searchParams)));
    if(!Object.hasOwn(assets,url.pathname))return reply(404,{error:'Page not found.'});
    const name=assets[url.pathname],bytes=await readFile(new URL('./public/'+name,import.meta.url));
    res.writeHead(200,{'Content-Type':types[name.split('.').at(-1)]+'; charset=utf-8'});res.end(bytes);
  }catch(e){if(!e.status)console.error(e.code||e.name);reply(e.status||503,{error:e.status?e.message:'Database unavailable.',...(e.field?{field:e.field}:{})});}
});
server.listen(Number(process.env.PORT||3000),()=>console.log('Game search listening on port '+server.address().port));
function close(){server.close(async()=>{await db.end();});}
process.on('SIGINT',close);process.on('SIGTERM',close);
