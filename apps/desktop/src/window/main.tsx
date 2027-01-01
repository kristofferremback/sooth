import "@sooth/web/zod"
import { CrashGuard } from "@sooth/web/ui"
import { createRoot } from "react-dom/client"
import { App } from "./app"
import { Desktop } from "./desktop"

createRoot(document.getElementById("root")!).render(
  <CrashGuard>
    <Desktop>
      <div className="title-bar" />
      <App />
    </Desktop>
  </CrashGuard>,
)
