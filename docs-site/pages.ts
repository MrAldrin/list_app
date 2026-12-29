/** The published pages. A file that is not listed here is never published. */
export type Page = { source: string; label: string };

/** Must match the folder on the home server that publish.ts writes to. */
export const BASE = "/listr-docs";

export const HOME = "docs/index.md";

export const GROUPS: { label: string; pages: Page[] }[] = [
  {
    label: "Use the app",
    pages: [
      { source: "docs/adding-items.md", label: "Adding items" },
      { source: "docs/item-pictures.md", label: "Pictures on items" },
      { source: "docs/item-sorting.md", label: "Sorting items" },
      {
        source: "docs/checked-item-visibility.md",
        label: "Hiding checked items",
      },
      { source: "docs/due-date-reminders.md", label: "Due dates" },
      { source: "docs/public-sharing.md", label: "Sharing one list" },
      { source: "docs/room-invitations.md", label: "Room invitations" },
      {
        source: "docs/home-screen-installation.md",
        label: "Home-screen installation",
      },
      { source: "docs/offline-viewing.md", label: "Offline use" },
    ],
  },
  {
    label: "Build and run it",
    pages: [
      { source: "docs/development.md", label: "Development guide" },
      { source: "frontend/README.md", label: "Frontend guide" },
      { source: "docs/local-network-testing.md", label: "Phone testing" },
      { source: "docs/testing.md", label: "Testing" },
      { source: "docs/browser-testing.md", label: "Browser tests" },
      { source: "docs/android-emulator-testing.md", label: "Android tests" },
      { source: "docs/deployment.md", label: "Deployment" },
    ],
  },
  {
    label: "Understand the code",
    pages: [
      { source: "ARCHITECTURE.md", label: "Architecture" },
      { source: "docs/phone-layout.md", label: "Phone layout" },
      { source: "docs/item-writes.md", label: "Item writes" },
      { source: "docs/change-tracking.md", label: "Change tracking" },
    ],
  },
  {
    label: "JSON API",
    pages: [
      { source: "docs/api.md", label: "Overview" },
      { source: "docs/api-rooms.md", label: "Rooms and sessions" },
      { source: "docs/api-sharing.md", label: "Sharing and invitations" },
      { source: "docs/api-admin.md", label: "Admin" },
      { source: "docs/api-lists-items.md", label: "Lists and items" },
      { source: "docs/api-sync.md", label: "Reading and live updates" },
      { source: "docs/api-reminders.md", label: "Personal reminders" },
    ],
  },
];

export function slug(source: string): string {
  if (source === HOME) return "index";
  if (source === "frontend/README.md") return "frontend";
  return source
    .replace(/^docs\//, "")
    .replace(/\.md$/, "")
    .toLowerCase();
}
