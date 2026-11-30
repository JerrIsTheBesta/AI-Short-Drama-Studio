import type { VideoCutProfile } from './capabilities/video'

export const SPLIT_RULES = {
  sequence: {
    budget: 'Combine continuous action and dialogue in the same setting where possible.',
    reaction: 'Combine nearby reactions and movement into a dialogue shot when appropriate.',
    excerpt: 'Keep continuous action by the same cast in one location together when it fits the model limit.',
    repair: 'Keep 2–4 consecutive short lines of one intent together in a 7–10-second shot where possible. Reserve a single line for short reactions or transitions. Do not exceed duration*4 characters.',
    merge: 'If needed, combine adjacent shots in the same location with the same cast and use camera movement and blocking rather than cuts.'
  },
  coverage: `CUTTING GRAMMAR (single take; one camera setup per shot)
Use one continuous camera setup per shot, with no internal cuts or framing changes.
Open a new location or time jump with a wide establishing shot, except when the source opens on a detail.
Use shot/reverse-shot for dialogue, alternating over-the-shoulder or single close-ups. Use a two-shot for touch, handoffs, or when distance matters.
Assign one speaker turn per shot. Keep consecutive lines of the same turn together when they fit. Use an insert for significant props and a separate close-up for a stated silent reaction.
Vary framing and angle: wide, medium, over-the-shoulder, reverse angle, close-up, insert. Avoid repeating identical framing and angle more than twice consecutively.
Use the shortest allowed shot duration that fits speech at its natural pace and gives the action time to read.
Use tts for explicitly off-screen or masked speakers, h3-dialogue for visible speech when the connection supports it, and none for silent shots.`
}

export function coverageRules(profile: VideoCutProfile) {
  return `${SPLIT_RULES.coverage}\nAllowed durations: ${profile.durations.join(', ')} seconds. Never exceed ${profile.max} seconds in a shot.`
}
