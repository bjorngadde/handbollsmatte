export type KeeperId = 'klassisk' | 'savehof' | 'warta';

export interface Kit {
  jersey: string; // body
  sleeve: string; // arms
  stripe: string | null; // vertical stripes on the body
  shorts: string; // shorts and legs
  number: string; // the "1" on the jersey
  edge: string | null; // light outline so dark kit parts show against the dark net
  hair: string;
  socks?: string; // defaults to the sleeve colour (3D keeper)
  trim?: string; // jersey hem/collar trim, defaults to the number colour (3D keeper)
}

export const KEEPERS: { id: KeeperId; name: string; kit: Kit }[] = [
  {
    id: 'klassisk',
    name: 'Klassisk',
    kit: { jersey: '#2bb673', sleeve: '#2bb673', stripe: null, shorts: '#1b2a3a', number: 'rgba(255,255,255,.9)', edge: null, hair: '#5a3a1e' },
  },
  {
    id: 'savehof',
    name: 'Sävehof',
    kit: { jersey: '#ffd200', sleeve: '#141414', stripe: null, shorts: '#141414', number: '#141414', edge: 'rgba(255,255,255,.55)', hair: '#e8c25a' },
  },
  {
    id: 'warta',
    name: 'HP Warta',
    kit: { jersey: '#ffffff', sleeve: '#ffffff', stripe: null, shorts: '#141414', number: '#141414', edge: 'rgba(255,255,255,.55)', hair: '#2b1d12' },
  },
];

export const kitFor = (id: KeeperId | undefined) => (KEEPERS.find((k) => k.id === id) ?? KEEPERS[0]).kit;
