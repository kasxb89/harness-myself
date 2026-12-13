/** Typed locale namespace for the shared prompt-writing factory. */
export const NS = 'prompt-assist'

/** Chinese prompt-assistance copy. */
export const zh = {
  title: 'AI 帮写',
  referenceCount: '将读取 {count} 张素材图片',
  adjust: '调整要求',
  feedback: '修改建议',
  feedbackPlaceholder: '例如：保留主体，让背景更简洁，增加柔和自然光',
  revise: '按建议修改',
  working: '正在优化提示词…',
  checkingAccount: '正在核验当前账号…',
  filled: '已填入提示词，可继续直接编辑',
  stop: '停止',
  stopped: '已停止等待，内容已保留。已发送的模型请求仍可能计费',
  stoppedLocal: '已停止，原有内容已保留',
  empty: '添加素材或写下想法，即可 AI 帮写',
  signIn: '登录后可使用 AI 帮写',
  busy: '请等素材上传或作品生成完成',
  changed: '原稿已变化，未覆盖你的内容，请重新点击 AI 帮写',
  requestHint: 'AI 帮写使用当前聊天模型与账号额度，仅修改提示词',
  modelLoading: '正在读取当前聊天模型…',
  selectionChanged: '聊天模型已变化，未覆盖原稿。已发送的请求可能计费，请确认模型后重试',
  visionRequired: '当前聊天模型不支持看图，请在聊天框选择支持看图的模型',
  error: 'AI 暂时无法完成，请稍后重试，内容已保留',
  expired: '登录已过期，请重新登录，内容已保留',
  balance: '余额不足，请充值，内容已保留',
  unavailable: '当前聊天模型暂不可用，请在聊天框选择当前账号可用的模型',
  invalid: '描述最多 7000 字，修改建议最多 2000 字，请精简后重试',
  chatRequired: '当前选择的是视频模型，请在聊天框切换到聊天模型后再帮写；素材与原稿已保留',
  referenceInvalid: '素材图片无法读取，请重新上传 PNG、JPEG 或 WebP 图片',
  referenceLimit: 'AI 帮写最多读取 9 张图片，单张不超过 6 MB，总计不超过 12 MB',
  storage: '记录无法保存，内容已保留，请检查本机存储后重试',
  resultStorage: '帮写结果暂未保存，模型请求可能已计费。原稿已保留，请检查本机存储后重试',
  resultUnknown: '本次帮写结果未知，模型请求可能已计费。原稿已保留，请先查看用量，再决定是否重试',
  invalidResponse: '模型返回的提示词不可用，本次请求可能已计费。原稿已保留，请检查用量后决定是否重试',
  accountChanged: '账号已变化，内容已保留，请刷新当前页面后重试',
  accountCheckFailed: '暂时无法核验账号，内容已保留，请刷新后重试',
  accountTimeout: '账号核验超时，已停止等待，原稿与素材已保留',
  timeout: '等待超时，已停止等待，原稿与素材已保留。模型请求可能已计费，请先核对用量再决定是否重试',
} as const

/** English prompt-assistance copy. */
export const en: Record<keyof typeof zh, string> = {
  title: 'AI writing',
  referenceCount: 'Using {count} material images',
  adjust: 'Adjust requirements',
  feedback: 'Revision feedback',
  feedbackPlaceholder: 'For example: keep the subject, simplify the background and add soft daylight',
  revise: 'Revise with feedback',
  working: 'Refining your prompt…',
  checkingAccount: 'Checking the current account…',
  filled: 'Prompt updated. Continue editing it directly.',
  stop: 'Stop',
  stopped: 'Stopped waiting. Your text is retained. A model request already sent may still be charged.',
  stoppedLocal: 'Stopped. Your existing content is retained.',
  empty: 'Add materials or describe your idea to use AI writing',
  signIn: 'Sign in to use AI writing',
  busy: 'Wait for material uploads or generation to finish',
  changed: 'Your draft changed and was not overwritten. Click AI writing again.',
  requestHint: 'AI writing uses the current chat model and your account’s credits, and updates the prompt only',
  modelLoading: 'Loading the current chat model…',
  selectionChanged: 'The chat model changed. Your draft was retained. A sent request may still be charged. Confirm the model before retrying.',
  visionRequired: 'The current chat model does not support images. Select an image-capable chat model.',
  error: 'AI writing is unavailable. Try again shortly. Your text is retained.',
  expired: 'Your session expired. Sign in again. Your text is retained.',
  balance: 'Insufficient balance. Please top up. Your text is retained.',
  unavailable: 'The current chat model is unavailable. Select a model available to your product account.',
  invalid: 'Use up to 7,000 characters for the prompt and 2,000 for feedback, then try again.',
  chatRequired: 'Select a chat model in the chat composer before writing. Your materials and draft are retained.',
  referenceInvalid: 'A material image is unavailable. Upload a PNG, JPEG or WebP image again.',
  referenceLimit: 'AI writing reads up to 9 images, 6 MB each and 12 MB in total.',
  storage: 'The record could not be saved. Your text is retained. Check local storage and try again.',
  resultStorage: 'The result could not be saved and the model request may have been charged. Your draft is retained. Check local storage before retrying.',
  resultUnknown: 'The writing result is unknown and the model request may have been charged. Your draft is retained. Check usage before deciding to retry.',
  invalidResponse: 'The model returned an unusable prompt and this request may have been charged. Your draft is retained. Check usage before deciding to retry.',
  accountChanged: 'The account changed. Your text is retained. Refresh this page before trying again.',
  accountCheckFailed: 'The account could not be verified. Your text is retained. Refresh and try again.',
  accountTimeout: 'Account verification timed out. Stopped waiting; your draft and materials are retained.',
  timeout: 'The wait timed out. Your draft and materials are retained. The model request may have been charged. Check usage before deciding to retry.',
}

/** Keys accepted by the prompt-assistance locale namespace. */
export type PromptAssistKey = keyof typeof zh

/** Yunshu currently ships Chinese and English copy for this feature. */
export const ja = en
export const es = en
export const fr = en
export const de = en
export const ru = en
export const pt = en
