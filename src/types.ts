export interface SavedPlace {
  name: string;
  address: string;
  url: string;
  note: string;
  // Google's stable id for the place, when the getlist entry carries one.
  // Survives renames, which a name search does not.
  cid?: string;
  coordinates: {
    lat: number;
    lng: number;
  };
}
