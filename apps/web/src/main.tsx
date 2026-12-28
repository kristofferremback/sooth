import "./zod"
import { createRoot } from "react-dom/client"
import { App } from "./app"
import { CrashGuard } from "./ui"

createRoot(document.getElementById("root")!).render(
  <CrashGuard>
    <App />
  </CrashGuard>,
)
