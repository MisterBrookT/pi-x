// Wraps the base piFooterHtml: the moon (health/index.ts MOON) gets the tooltip "evening".
export default String.raw`
piFooterHtml=(base=>(fs,cwd)=>base(fs,cwd).replace('☾','<span class="pf-moon" title="evening" aria-label="evening">☾</span>'))(piFooterHtml);
`;
