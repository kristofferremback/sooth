/**
 * A page sends the id of the account it shows. When the browser's cookie is for another account by now, the answer is
 * 409 `account_changed` and nothing happens.
 */
export const USER_HEADER = "x-sooth-user"
/** The same for a WebSocket, which a page can only give an address. */
export const USER_PARAM = "user"
