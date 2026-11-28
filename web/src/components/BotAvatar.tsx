import React, { useEffect, useRef } from 'react';
import { mountAvatar } from '../lib/open-bot-avatar/dom/index.ts';
import type { MountedAvatar } from '../lib/open-bot-avatar/dom/index.ts';
import type { AvatarState } from '../lib/open-bot-avatar/types.ts';
import { getAvatarDefinition } from '../lib/avatarRegistry';
import type { AvatarShape, BotStatus } from '../types';

interface BotAvatarProps {
  shape?: AvatarShape;
  color?: string;
  status?: BotStatus;
  size?: number;
  followPointer?: boolean;
  still?: boolean;
  delayMs?: number;
}

function mapStatusToState(status?: BotStatus): AvatarState {
  switch (status) {
    case 'working':
      return 'working';
    case 'waiting_approval':
      return 'waiting';
    case 'error':
      return 'blocked';
    case 'idle':
    default:
      return 'idle';
  }
}

export const BotAvatar: React.FC<BotAvatarProps> = ({
  shape = 'ghost',
  color = '#3B82F6',
  status = 'idle',
  size = 38,
  followPointer = true,
  still = false,
}) => {
  const hostRef = useRef<HTMLDivElement>(null);
  const mountedRef = useRef<MountedAvatar | null>(null);

  const definition = getAvatarDefinition(shape);
  const avatarState = mapStatusToState(status);

  useEffect(() => {
    const el = hostRef.current;
    if (!el) return;

    const instance = mountAvatar(el, {
      definition,
      color,
      eyeColor: '#18181B',
      depth: 6,
      state: avatarState,
      followPointer: !still && followPointer,
      still,
      label: '',
    });
    mountedRef.current = instance;

    return () => {
      instance.destroy();
      mountedRef.current = null;
    };
    // Re-mount cleanly if definition or still mode changes
  }, [definition, still]);

  useEffect(() => {
    mountedRef.current?.update({
      color,
      state: avatarState,
      followPointer: !still && followPointer,
    });
  }, [color, avatarState, followPointer, still]);

  return (
    <div
      className="relative inline-flex items-center justify-center shrink-0"
      style={{ width: size, height: size }}
    >
      <div
        ref={hostRef}
        className="w-full h-full [&>canvas]:w-full [&>canvas]:h-full [&>svg]:w-full [&>svg]:h-full"
      />
      {status === 'waiting_approval' && (
        <span className="absolute -top-0.5 -right-0.5 w-2.5 h-2.5 rounded-full bg-amber-500 ring-2 ring-[#FBFBFB]" />
      )}
      {status === 'working' && (
        <span className="absolute -bottom-0.5 -right-0.5 w-2.5 h-2.5 rounded-full bg-blue-500 ring-2 ring-[#FBFBFB] flex items-center justify-center">
          <span className="w-full h-full rounded-full bg-blue-400 animate-ping opacity-60" />
        </span>
      )}
    </div>
  );
};

interface GroupAvatarClusterProps {
  members?: { avatarShape?: AvatarShape; avatarColor?: string }[];
  waiting?: boolean;
}

export const GroupAvatarCluster: React.FC<GroupAvatarClusterProps> = ({
  members = [],
  waiting = false,
}) => {
  const shown = members.slice(0, 3);

  return (
    <div className="relative flex items-center -space-x-2 shrink-0">
      {shown.map((m, idx) => {
        const tint = m.avatarColor ?? '#6366F1';
        return (
          <div
            key={idx}
            className="vp-group-avatar-chip w-7 h-7 aspect-square rounded-full overflow-hidden flex items-center justify-center shrink-0 ring-2 ring-[#FBFBFB]"
            style={{
              zIndex: 3 - idx,
              backgroundColor: `color-mix(in srgb, ${tint} 14%, #ffffff)`,
            }}
          >
            <BotAvatar
              shape={m.avatarShape ?? 'brain'}
              color={tint}
              size={22}
              followPointer={true}
            />
          </div>
        );
      })}
      {waiting && (
        <span className="absolute -top-0.5 -right-0.5 w-2.5 h-2.5 rounded-full bg-amber-500 ring-2 ring-[#FBFBFB] z-10" />
      )}
    </div>
  );
};
