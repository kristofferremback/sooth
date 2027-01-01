const ITEM = "nav"

/**
 * Whether the navigation was there last time. Until the server has said who someone is, the page is laid out as it most
 * likely stays. Without storage that is how it looks to someone who is signed out.
 */
export function hadNav(): boolean {
  try {
    return localStorage.getItem(ITEM) !== null
  } catch {
    return false
  }
}

export function rememberNav(has: boolean): void {
  try {
    if (has) localStorage.setItem(ITEM, "")
    else localStorage.removeItem(ITEM)
  } catch {
    // Then the next page guesses.
  }
}
