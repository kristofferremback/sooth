import { ICONS } from "@sooth/client/icons"

const DRAWABLES = `${import.meta.dir}/../android/app/src/main/res/drawable`

const FILLED = `
        android:fillColor="#FFFFFFFF"`

/** Drawn as an outline, and one of them also filled. */
for (const [name, path] of Object.entries({ ...ICONS, pinned: ICONS.pin })) {
  await Bun.write(
    `${DRAWABLES}/ic_${name}.xml`,
    `<!-- Made by scripts/icons.ts. -->
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="24dp"
    android:height="24dp"
    android:viewportWidth="24"
    android:viewportHeight="24">
    <path
        android:pathData="${path}"${name === "pinned" ? FILLED : ""}
        android:strokeColor="#FFFFFFFF"
        android:strokeWidth="1.4"
        android:strokeLineCap="round"
        android:strokeLineJoin="round" />
</vector>
`,
  )
}
