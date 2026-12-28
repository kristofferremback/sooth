/** Private keys that can't be read back out, one per account, in this browser's IndexedDB. */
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
  run<CryptoKey | undefined>("readonly", (store) => store.get(userId)).then((key) => key ?? null)
export const saveKey = (userId: string, key: CryptoKey) => run("readwrite", (store) => store.put(key, userId))
export const deleteKey = (userId: string) => run("readwrite", (store) => store.delete(userId))
