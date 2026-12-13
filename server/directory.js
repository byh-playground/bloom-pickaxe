import { createChannelDirectory } from '../src/vendor/gamekit/game-server.js';

export const mineChannelNames = (count) => Array.from({ length: count }, (_, i) => 'mine-' + i);

// Channel assignment shared by the local server and the Cloudflare
// directory Durable Object. Channels are fixed names (mine-0..mine-N-1);
// every admission re-ranks them by live occupancy and packs new players
// into the fullest channel with a free seat, so the shared mine stays
// populated instead of spreading thin. GameKit's directory performs the
// reservation in that ranked order; the destination channel verifies
// capacity atomically when it allocates the ticket.
export function createMineDirectory({ count, inspect, reserve }) {
    const names = mineChannelNames(count);
    async function assign(options) {
        const rooms = await Promise.all(
            names.map(async (channelId, i) => {
                try {
                    return { channelId, instanceId: String(i), ...(await inspect(channelId)) };
                } catch {
                    return { channelId, instanceId: String(i), unavailable: true };
                }
            }),
        );
        rooms.sort(
            (a, b) => (b.playing || 0) - (a.playing || 0) || (b.occupied || 0) - (a.occupied || 0),
        );
        const instances = rooms.map((room) => ({
            id: room.instanceId,
            maxChannels: 1,
            open() {},
            reserve(id) {
                if (room.unavailable) throw Error('Channel unavailable');
                return reserve(id);
            },
            retire: () => false,
        }));
        return createChannelDirectory({ instances, maxChannels: count, placements: rooms }).assign(
            options,
        );
    }

    return {
        assign,
        has: (channelId) => names.includes(channelId),
        names,
    };
}
