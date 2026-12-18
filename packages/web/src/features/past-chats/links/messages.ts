/**
 * Every line a link to a past chat shows, and Copy link's words (memory and
 * history M10c). The opener says only what happened to the asking: once it has
 * navigated, the pane that shows the chat says what happened to the reveal.
 */
export const PAST_CHAT_LINK_LINES = Object.freeze({
  looking: 'Looking for that message…',
  busy: 'Puddle is busy with its history. Click the link again in a moment.',
  unavailable: 'That chat cannot be read just now.',
  moved: 'Puddle cannot find that message in the chat now.',
  openConversation: 'Open the conversation',
  failed: 'Puddle could not look up that link.',
  otherProfile: 'This link is for another profile, so it was not opened.',
  copyLink: 'Copy link',
  copied: 'Link copied.',
  copyFailed: 'Could not copy the link. Allow clipboard access and try again.',
  nothingToCopy: 'None of the messages from you or Claude shown here can be linked to.',
});

export type PastChatLinkLineKey = keyof typeof PAST_CHAT_LINK_LINES;
