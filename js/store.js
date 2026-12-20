// Rooms kept in this browser (IndexedDB). Nothing is sent anywhere.
let opening = null;
function database() {
  return opening ||= new Promise((ok, no) => {
    const r = indexedDB.open('room3d', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('rooms', { keyPath: 'id' });
    r.onsuccess = () => { r.result.onclose = r.result.onversionchange = () => { r.result.close(); opening = null; }; ok(r.result); };
    r.onerror = () => no(r.error);
  }).catch(e => { opening = null; throw e; });
}
// Resolves once the browser has really written the change, not when it was merely asked to.
async function run(access, action) {
  const t = (await database()).transaction('rooms', access), q = action(t.objectStore('rooms'));
  return new Promise((ok, no) => { t.oncomplete = () => ok(q.result); t.onerror = t.onabort = () => no(t.error || q.error); });
}
export const listRooms = async () => (await run('readonly', s => s.getAll())).sort((a, b) => b.updated - a.updated);
export const readRoom = id => run('readonly', s => s.get(id));
export const writeRoom = room => run('readwrite', s => s.put(room));
export const removeRoom = id => run('readwrite', s => s.delete(id));
// Asks the browser not to clear the rooms when it runs out of space.
export const protect = () => navigator.storage?.persist?.().catch(() => {});
