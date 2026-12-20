// Oxlint cannot run the content mapper. Only its project needs a fallback
// after svelte-check removes Svelte's own wildcard declaration.
declare module "*.svelte" {
  const component: import("svelte").Component;
  export default component;
}
