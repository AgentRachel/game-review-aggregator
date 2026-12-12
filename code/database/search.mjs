const PAGE_SIZE = 24;

function invalid(message) { throw Object.assign(new Error(message), {status:400}); }
function numberId(value) {
  if (!value) return null;
  if (!/^[1-9]\d{0,9}$/.test(value) || Number(value)>4294967295) invalid('Invalid filter ID.');
  return Number(value);
}
export function parseSearch(params) {
  const title = (params.get('q') || '').trim();
  if (title.length > 255) invalid('Title must be 255 characters or fewer.');
  const min = params.get('minRating');
  if (min && (!/^(?:\d(?:\.\d{1,2})?|10(?:\.0{1,2})?)$/.test(min))) invalid('Minimum rating must be between 0 and 10.');
  const page = params.get('page') || '1';
  if (!/^[1-9]\d{0,6}$/.test(page)) invalid('Invalid page number.');
  return {title, genre:numberId(params.get('genre')), platform:numberId(params.get('platform')),
    minRating:min ? Number(min) : null, page:Number(page)};
}
const linkTables = {
  genres: ['GameGenres','Genres','genre_id','genre_name'],
  platforms: ['GamePlatforms','Platforms','platform_id','platform_name']
};
export async function filterOptions(db) {
  const lists = await Promise.all(Object.entries(linkTables).map(async ([key,[,table,id,name]]) => {
    const [rows] = await db.execute('SELECT '+id+' AS id, '+name+' AS name FROM '+table+' ORDER BY '+name);
    return [key,rows];
  }));
  return Object.fromEntries(lists);
}
export async function searchGames(db, input) {
  const conditions = [], args = [], ranking = [];
  let order = '';
  if (input.title) {
    const literal = input.title.replace(/[!%_]/g, '!$&');
    conditions.push("g.title LIKE ? ESCAPE '!'");
    args.push('%'+literal+'%');
    order = "CASE WHEN g.title = ? THEN 0 WHEN g.title LIKE ? ESCAPE '!' THEN 1 ELSE 2 END, ";
    ranking.push(input.title,literal+'%');
  }
  if (input.genre !== null) {
    conditions.push('EXISTS (SELECT 1 FROM GameGenres gg WHERE gg.game_id=g.game_id AND gg.genre_id=?)');
    args.push(input.genre);
  }
  if (input.platform !== null) {
    conditions.push('EXISTS (SELECT 1 FROM GamePlatforms gp WHERE gp.game_id=g.game_id AND gp.platform_id=?)');
    args.push(input.platform);
  }
  if (input.minRating !== null) {
    conditions.push('a.avg_combined_rating >= ?'); args.push(input.minRating);
  }
  const where = conditions.length ? ' WHERE '+conditions.join(' AND ') : '';
  const sql = 'SELECT g.game_id AS id,g.title,g.description,g.image_url,a.avg_combined_rating AS rating,'+
    'a.combined_rating_count AS ratingCount,a.user_review_count AS reviews '+
    'FROM Games g JOIN GameAggregateRatings a ON a.game_id=g.game_id'+where+
    ' ORDER BY '+order+'g.title,g.game_id LIMIT '+(PAGE_SIZE+1)+' OFFSET '+((input.page-1)*PAGE_SIZE);
  const [rows] = await db.execute(sql,[...args,...ranking]);
  const games=rows.slice(0,PAGE_SIZE).map(g=>({...g,genres:[],platforms:[]}));
  if(games.length){
    const ids=games.map(g=>g.id), byId=new Map(games.map(g=>[g.id,g]));
    await Promise.all(Object.entries(linkTables).map(async ([key,[junction,table,id,name]])=>{
      const [tags]=await db.execute('SELECT j.game_id,t.'+name+' AS name FROM '+junction+' j JOIN '+table+
        ' t ON t.'+id+'=j.'+id+' WHERE j.game_id IN ('+ids.map(()=>'?').join(',')+') ORDER BY t.'+name,ids);
      for(const tag of tags)byId.get(tag.game_id)[key].push(tag.name);
    }));
  }
  return {games,page:input.page,hasMore:rows.length>PAGE_SIZE};
}
