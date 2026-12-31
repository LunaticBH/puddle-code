import { Alpamayo } from './Alpamayo';
import { ClubRoom } from './ClubRoom';
import { HalfMoonBay } from './HalfMoonBay';
import { HongKong } from './HongKong';
import { SanFrancisco } from './SanFrancisco';
import { TrailCamp } from './TrailCamp';
import { VaughanLibrary } from './VaughanLibrary';
import { Zhangjiajie } from './Zhangjiajie';
import type { HostBackground } from './preferences';

export function LandscapeWallpaper({ pattern }: { pattern: HostBackground['pattern'] }) {
  if (pattern === 'alpamayo') return <Alpamayo />;
  if (pattern === 'hong-kong') return <HongKong />;
  if (pattern === 'san-francisco') return <SanFrancisco />;
  if (pattern === 'vaughan-library') return <VaughanLibrary />;
  if (pattern === 'club-room') return <ClubRoom />;
  if (pattern === 'half-moon-bay') return <HalfMoonBay />;
  if (pattern === 'zhangjiajie') return <Zhangjiajie />;
  if (pattern === 'trail-camp') return <TrailCamp />;
  return null;
}
