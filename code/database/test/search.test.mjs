import test from 'node:test';
import assert from 'node:assert/strict';
import {parseSearch,searchGames} from '../search.mjs';
const parse=s=>parseSearch(new URLSearchParams(s));
test('Search trims titles and accepts 0 and 10 rating boundaries',()=>{
 assert.equal(parse('q=++Bodycam++').title,'Bodycam');
 for(const n of ['0','8.50','10.00'])assert.equal(parse('minRating='+n).minRating,Number(n));
 assert.equal(parse('').minRating,null);
});
test('Invalid filters and pagination are rejected',()=>{
 for(const s of ['minRating=-0.1','minRating=10.1','minRating=abc','page=0','page=NaN','genre=-3','platform=4294967296'])assert.throws(()=>parse(s));
});
test('Title wildcards are literal and every selected filter is bound',async()=>{
 const calls=[];const db={execute:async(sql,args)=>{calls.push({sql,args});return [[]];}};
 await searchGames(db,parse('q=100%25_!&genre=2&platform=3&minRating=8'));
 assert.deepEqual(calls[0].args,['%100!%!_!!%',2,3,8,'100%_!','100!%!_!!%']);
 assert.match(calls[0].sql,/GameAggregateRatings/);
});
test('Next page is offered only when another row exists',async()=>{
 const records=Array.from({length:25},(_,i)=>({id:i+1,title:'Game '+i}));
 const db={execute:async sql=>[sql.includes('GameAggregateRatings')?records:[]]};
 const data=await searchGames(db,parse(''));assert.equal(data.games.length,24);assert.equal(data.hasMore,true);
 records.pop();assert.equal((await searchGames(db,parse(''))).hasMore,false);
});
