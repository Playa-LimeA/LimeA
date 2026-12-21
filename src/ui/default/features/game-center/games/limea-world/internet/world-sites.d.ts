declare module 'virtual:world-sites' {
  export interface WorldSite {
    host: string;
    name: string;
    category: string;
    description: string;
    title: string;
    labels: string[];
    body: string;
    icon: string;
    load(): Promise<string>;
  }
  const sites: WorldSite[];
  export default sites;
}
