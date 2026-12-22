export type LandingInstruction = {
  id: string;
  stepNumber: number;
  title: string;
  description: string;
  sortOrder: number;
  iconType?: string | null;
};

export type TvNavItem = {
  label: string;
  icon: string;
  highlight?: boolean;
  /** Navigate TV UI: e.g. "menus" → ?view=menus&room=… */
  view?: string;
};

export type LandingPageData = {
  id: string;
  hotelName: string;
  subtitle: string;
  welcomeTitle: string;
  welcomeMessage?: string | null;
  guestName?: string | null;
  logoUrl?: string | null;
  backgroundImageUrl?: string | null;
  castProgram?: {heading:string;format:"banner"|"cinema"; slides:{type:"IMAGE"|"VIDEO";url:string;seconds:number}[]};
  heroImageUrl?: string | null;
  primaryColor: string;
  secondaryColor: string;
  tertiaryColor: string;
  quaternaryColor: string;
  showTemperature: boolean;
  showDateTime: boolean;
  footerCredit?: string | null;
  pairingSiteHost?: string | null;
  remoteHint?: string | null;
  weatherLabel?: string | null;
  weatherDisplay?: string | null;
  tvBackgroundImageUrl?: string | null;
  tvNavItems?: TvNavItem[] | null;
  instructions: LandingInstruction[];
};
