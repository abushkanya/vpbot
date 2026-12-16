import type { AvatarDefinition } from './open-bot-avatar/types.ts';
import { examples } from './open-bot-avatar/examples.ts';

import ghostJson from './open-bot-avatar/gallery/ghost.json';
import shieldJson from './open-bot-avatar/gallery/shield.json';
import magnifierJson from './open-bot-avatar/gallery/magnifier.json';
import brainJson from './open-bot-avatar/gallery/brain.json';
import catJson from './open-bot-avatar/gallery/cat.json';
import rocketJson from './open-bot-avatar/gallery/rocket.json';
import starJson from './open-bot-avatar/gallery/star.json';
import cloudJson from './open-bot-avatar/gallery/cloud.json';
import witchHatJson from './open-bot-avatar/gallery/witch-hat.json';
import bunnyJson from './open-bot-avatar/gallery/bunny.json';

export interface AvatarPreset {
  id: string;
  label: string;
  definition: AvatarDefinition;
}

const byId = (id: string) => examples.find((e) => e.id === id)!;

export const AVATAR_PRESETS: AvatarPreset[] = [
  { id: 'ghost', label: 'Ghost', definition: ghostJson as AvatarDefinition },
  { id: 'shield', label: 'Shield', definition: shieldJson as AvatarDefinition },
  { id: 'magnifier', label: 'Magnifier', definition: magnifierJson as AvatarDefinition },
  { id: 'brain', label: 'Brain', definition: brainJson as AvatarDefinition },
  { id: 'rocket', label: 'Rocket', definition: rocketJson as AvatarDefinition },
  { id: 'cat', label: 'Cat', definition: catJson as AvatarDefinition },
  { id: 'star', label: 'Star', definition: starJson as AvatarDefinition },
  { id: 'cloud', label: 'Cloud', definition: cloudJson as AvatarDefinition },
  { id: 'witch-hat', label: 'Witch Hat', definition: witchHatJson as AvatarDefinition },
  { id: 'bunny', label: 'Bunny', definition: bunnyJson as AvatarDefinition },
  { id: 'lightbulb', label: 'Lightbulb', definition: byId('lightbulb') },
  { id: 'mug', label: 'Mug', definition: byId('mug') },
];

export function getAvatarDefinition(id?: string): AvatarDefinition {
  const found = AVATAR_PRESETS.find((p) => p.id === id);
  return found ? found.definition : (ghostJson as AvatarDefinition);
}
