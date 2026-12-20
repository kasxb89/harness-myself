/** Provider payloads are synthetic and contain no local account or session data. */
export const inboundText = '你好，离线验证'
const text = inboundText
const email = 'user@example.org'
const matrixRoom = '!room:example.org'
const chatGuid = 'iMessage;-;' + email

export interface ImFixture {
  channel: string
  client: string
  kind: string
  route: Record<string, string>
  parser?: { file: string; entry: string; args: unknown[] }
}

export const imFixtures: ImFixture[] = [
  {
    channel: 'weixin', client: 'HarnessClient', kind: 'user', route: { toUserId: 'wx-test' },
    parser: {
      file: 'weixin-bridge', entry: 'weixinInboundMessage',
      args: [{ from_user_id: 'wx-test', item_list: [{ type: 1, text_item: { text } }] }],
    },
  },
  {
    channel: 'feishu', client: 'HarnessClient', kind: 'user', route: { openId: 'ou_test' },
    parser: {
      file: 'message-utils', entry: 'extractInboundMessage',
      args: [{ message: { message_type: 'text', content: JSON.stringify({ text }) } }],
    },
  },
  {
    channel: 'dingtalk', client: 'HarnessClient', kind: 'user', route: { userId: 'test' },
    parser: {
      file: 'dingtalk-bridge', entry: 'dingtalkInboundMessage',
      args: [{ msgtype: 'text', text: { content: text } }],
    },
  },
  {
    channel: 'qq', client: 'QqHarnessClient', kind: 'user', route: { userOpenId: 'test' },
    parser: { file: 'qq-bridge', entry: 'qqInboundMessage', args: [{ content: text }] },
  },
  {
    channel: 'wecom', client: 'WecomHarnessClient', kind: 'user', route: { chatId: 'test' },
    parser: {
      file: 'wecom-bridge', entry: 'wecomInboundMessage',
      args: [{ body: { msgtype: 'text', text: { content: text } } }],
    },
  },
  {
    channel: 'wecom-app', client: 'WecomAppHarnessClient', kind: 'user', route: { chatId: 'test' },
    parser: {
      file: 'wecom-app-api', entry: 'parseWecomAppPlainMessage',
      args: [JSON.stringify({ msgtype: 'text', text: { content: text }, from: { userid: 'test' } })],
    },
  },
  {
    channel: 'slack', client: 'SlackHarnessClient', kind: 'conversation', route: { channelId: 'D1' },
    parser: {
      file: 'slack-runtime', entry: 'normalizeSlackEvent',
      args: [{ event_id: 'E1', event: { channel: 'D1', user: 'U1', ts: '11', type: 'message', channel_type: 'im', text } }, 'Ubot'],
    },
  },
  {
    channel: 'discord', client: 'DiscordHarnessClient', kind: 'channel', route: { channelId: '2' },
    parser: {
      file: 'discord-runtime', entry: 'normalizeDiscordMessage',
      args: [{ id: '1', channel_id: '2', author: { id: '3' }, content: text }, '4'],
    },
  },
  {
    channel: 'telegram', client: 'TelegramHarnessClient', kind: 'chat', route: { chatId: '87' },
    parser: {
      file: 'telegram-runtime', entry: 'normalizeTelegramUpdate',
      args: [
        { update_id: 1, message: { message_id: 4, chat: { id: 87, type: 'private' }, from: { id: 87 }, text } },
        { botId: '54', username: 'bot' },
      ],
    },
  },
  {
    channel: 'matrix', client: 'MatrixHarnessClient', kind: 'room', route: { roomId: matrixRoom },
    parser: {
      file: 'matrix-normalize', entry: 'normalizeMatrixTimelineEvent',
      args: [{
        event: { sender: '@user:example.org', event_id: '$event', type: 'm.room.message', content: { msgtype: 'm.text', body: text } },
        roomId: matrixRoom, botUserId: '@bot:example.org', isDirect: true,
      }],
    },
  },
  {
    channel: 'email', client: 'EmailHarnessClient', kind: 'user', route: { address: email },
    parser: {
      file: 'transports/agent-mail', entry: 'normalizeAgentMailMessage',
      args: [{ message_id: '1', from: email, body: text }],
    },
  },
  {
    channel: 'imessage', client: 'IMessageHarnessClient', kind: 'user', route: { chatGuid },
    parser: {
      file: 'imessage-api', entry: 'normalizeIMessage',
      args: [{ guid: '1', chatGuid, sender: email, text }],
    },
  },
  // The published package bundles Baileys. Its source module has no standalone SDK dependency.
  // Exercise this channel at its normalized bridge boundary rather than imitating the SDK.
  {
    channel: 'whatsapp', client: 'WhatsappHarnessClient', kind: 'user', route: { jid: '123456@s.whatsapp.net' },
  },
]
