// Window debug hooks installed by eventbus.js / reactive.js (declared here
// because types/globals.d.ts is owned by the app shell).
interface Window {
  __fireEvent?: (evt: Record<string, any>) => any;
  __eventLog?: () => any[];
  __reactiveToggle?: (on: boolean) => any;
  __reactiveState?: () => any;
}