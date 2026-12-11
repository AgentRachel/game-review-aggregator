import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {connect} from '../db.mjs';
import {filterOptions,parseSearch,searchGames} from '../search.mjs';
test('Real MySQL schema: lookup, platform, genre, published-only rating, literal title and multi-tag deduplication',async()=>{
 if(!process.env.TEST_DATABASE_URL)throw Error('Set TEST_DATABASE_URL to a test database initialized with the team MySQL schema.');
 const pool=connect(process.env.TEST_DATABASE_URL);const c=await pool.getConnection();
 const key=randomUUID().replaceAll('-','').slice(0,16);
 async function insert(sql,args){return (await c.execute(sql,args))[0].insertId;}
 try{
  await c.beginTransaction();
  const exact=await insert('INSERT INTO Games(title) VALUES(?)',[key+'%_']);
  await insert('INSERT INTO Games(title) VALUES(?)',[key+'AB']);
  const genre=await insert('INSERT INTO Genres(genre_name) VALUES(?)',[key]);
  const platform=await insert('INSERT INTO Platforms(platform_name) VALUES(?)',[key]);
  await c.execute('INSERT INTO GameGenres VALUES(?,?)',[exact,genre]);
  await c.execute('INSERT INTO GamePlatforms VALUES(?,?)',[exact,platform]);
  const secondGenre=await insert('INSERT INTO Genres(genre_name) VALUES(?)',[key+'b']);
  await c.execute('INSERT INTO GameGenres VALUES(?,?)',[exact,secondGenre]);
  for(const [i,rating,pub] of [[1,8,true],[2,0,false]]){
   const uid=await insert('INSERT INTO Users(username,email,password_hash) VALUES(?,?,?)',[key+i,key+i+'@example.invalid','test-fixture']);
   await c.execute('INSERT INTO Reviews(user_id,game_id,rating,is_published) VALUES(?,?,?,?)',[uid,exact,rating,pub]);
  }
  const filter={q:key.toUpperCase()+'%_',genre:String(genre),platform:String(platform),minRating:'8'};
  const find=async(extra={})=>searchGames(c,parseSearch(new URLSearchParams({...filter,...extra})));
  const {games}=await find();assert.deepEqual(games.map(g=>g.id),[exact]);assert.equal(games[0].rating,8);assert.equal(Number(games[0].reviews),1);assert.equal(games[0].genres.length,2);
  assert.equal((await find({minRating:'8.01'})).games.length,0);
  assert.equal((await find({q:key,genre:'',platform:'',minRating:''})).games.length,2);
  const opts=await filterOptions(c);assert.ok(opts.platforms.some(p=>p.id===platform));
 }finally{await c.rollback();c.release();await pool.end();}
});
