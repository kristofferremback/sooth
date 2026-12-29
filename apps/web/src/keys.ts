/**
 * Recovery keys, one per account, in this browser's IndexedDB. They have to be readable: an unlocked browser hands its
 * key on to the next device. The content security policy keeps scripts from elsewhere off the page.
 */
const STORE = "keys"

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("sooth", 1)
    request.onupgradeneeded = () => request.result.createObjectStore(STORE)
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

async function run<T>(mode: IDBTransactionMode, action: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openDatabase()
  try {
    return await new Promise((resolve, reject) => {
      const transaction = db.transaction(STORE, mode)
      const request = action(transaction.objectStore(STORE))
      transaction.oncomplete = () => resolve(request.result)
      transaction.onabort = () => reject(transaction.error)
    })
  } finally {
    db.close()
  }
}

export const loadKey = (userId: string) =>
  run<unknown>("readonly", (store) => store.get(userId)).then((key) => (typeof key === "string" ? key : null))
export async function saveKey(userId: string, recoveryKey: string): Promise<void> {
  await run("readwrite", (store) => store.put(recoveryKey, userId))
  // Otherwise a browser that runs out of room, or that isn't used for a while, may throw it away.
  void navigator.storage.persist()
}
export const deleteKey = (userId: string) => run("readwrite", (store) => store.delete(userId))
