import * as z from "zod"

// Zod would otherwise try to compile its checks, which the content security policy reports as a violation. It decides
// when a schema is made, so this has to be imported before any of them.
z.config({ jitless: true })
