import { Alpamayo } from './Alpamayo';
import { AlpineMarmot } from './AlpineMarmot';
import { CapraIbex } from './CapraIbex';
import { ClubRoom } from './ClubRoom';
import { HalfMoonBay } from './HalfMoonBay';
import { HongKong } from './HongKong';
import { ManOWar } from './ManOWar';
import { SanFrancisco } from './SanFrancisco';
import { TrailCamp } from './TrailCamp';
import { VaughanLibrary } from './VaughanLibrary';
import { Zhangjiajie } from './Zhangjiajie';
import type { BackgroundLibrary } from './background-library';

export function LandscapeWallpaper({ pattern }: { pattern: BackgroundLibrary['pattern'] }) {
  if (pattern === 'alpamayo') return <Alpamayo />;
  if (pattern === 'hong-kong') return <HongKong />;
  if (pattern === 'san-francisco') return <SanFrancisco />;
  if (pattern === 'vaughan-library') return <VaughanLibrary />;
  if (pattern === 'club-room') return <ClubRoom />;
  if (pattern === 'half-moon-bay') return <HalfMoonBay />;
  if (pattern === 'zhangjiajie') return <Zhangjiajie />;
  if (pattern === 'trail-camp') return <TrailCamp />;
  if (pattern === 'man-o-war') return <ManOWar />;
  if (pattern === 'alpine-marmot') return <AlpineMarmot />;
  if (pattern === 'capra-ibex') return <CapraIbex />;
  return null;
}
