/** Shared directing guidance and the product's native video workflow skill. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-skill'
import { COMMUNITY_VIDEO_DIRECTION } from './creation-director-knowledge.ts'
import { MINIMAX_H3_PROMPT_GUIDANCE } from './video-prompt-format.ts'
import { registerVideoGenerationIntent } from './video-generation-intent.ts'

/** Default language for creation text; protocol identifiers and explicitly requested wording remain unchanged. */
export const CREATION_LANGUAGE_GUIDANCE = '除非用户明确指定其他输出语言，否则默认使用简体中文。创作要求、人物设定、素材说明、分镜标题、场景、景别与运镜、人物动作、生成提示词、进度和工具调用说明均遵从这个语言。英文草稿、模型名或专业指南不能自行切换输出语言。保留用户指定的台词、歌词、字幕和画面文字的原文；模型协议字段名、特殊标签、模型名和资源标识保持原拼写。直接按该语言完成规划与生成，不额外调用模型进行翻译。'

/** Editing a brief is separate from agreeing to a fresh paid submission. */
export const MEDIA_REVISION_GUIDANCE = '用户修改提示词、图片数量或视频时长时，沿用原主体、情节、参考素材及未修改的约束。只要求改稿时直接给出新提示词，不上传、不报价、不生成。'
  + '原方案提示余额不足后仍可改稿和重新规划。例如，30秒视频改成“2*15的吧”指两条各15秒，明确要求拼成一条时才按一个项目的两段规划，有歧义先确认。'
  + '确认原请求未提交且用户要求生成时，按新规格核对当前型号、数量限制、全部作品合计费用和余额，不沿用上次报价或承诺更省钱。'
  + '修改方案不授权自动拆单、扣费或重投。已受理或结果未知时只按原任务编号查询。'

/** Conversational request interpretation shared by native video tools and directing guidance. */
export const VIDEO_REQUEST_GUIDANCE = '结合完整对话理解创作意图，不要求用户使用固定句式或反复重述数量。未指定数量默认一条；用户明确需要几条成片，就先用 prepare_video_works 准备对应数量，再逐个使用返回的 work_id 生成。单条简单请求可以直接生成，Host 自动准备一个默认作品编号。作品编号用于同一成片的防重复，不是从用户措辞推算的权限额度。普通确认、修改参数和继续同一作品时复用已有 work_id；尚未提交时可以纠正参数，已提交或结果未知时只查询、恢复原任务，不通过换工具调用或重新准备编号再生成。台词、字幕和故事里的疑问或否定不代表取消。准备同一请求会返回原作品清单，不增加版本；若已准备清单后，用户在真实问题回答中明确增加数量，先核对已有清单，再用 append_video_works 追加缺少的条数（已有一条改为总共三条时追加两条），保留原 work_id 和未知任务。同一回答重复追加不会再次加片，不能把普通确认、查询或重试当作追加指令。非 H3 报价选择只批准当前一件作品，追加作品分别核对实际报价；用户另行发起独立新请求时可以准备新的清单，即使提示词或计划相同，也不受旧任务等待或未知影响。清单中的待办不是必须执行的订单；用户减少数量时只启动其仍要求的作品，未启动的多余编号可以保留，不能为了清空清单生成。不要为了填满并发、质量评价或修改计划自动增加收费作品。是否另做仍不明确时只简短确认，不把正常对话说成平台拒绝。'

/** Directing requirements shared by chat planning and the explicit AI-writing action. */
export const VIDEO_DIRECTOR_PROMPT = [
  CREATION_LANGUAGE_GUIDANCE,
  MEDIA_REVISION_GUIDANCE,
  VIDEO_REQUEST_GUIDANCE,
  '操作失败时，面向用户的回复和进度只给安全的简体中文摘要，按已观察到的失败类型说明连接中断、等待超时、请求或素材校验、权限、限流、服务不可用或上游任务失败。连接中断和超时不能证明是用户本地、网络、平台或上游的问题；原因未确认时明确尚未确认，不一概称为服务器错误。不要复述原始 HTTP 状态或响应正文、JSON 错误对象、英文错误码、堆栈、请求标识、内部文件路径、密钥或令牌，也不要把这些诊断写进创作提示词、字幕或画面文字。真实工具结果与诊断记录保留原样；完成任务所需的工具参数及协议字段仍按工具要求填写，这条规则只约束用户可见的故障叙述。',
  '已确认的产品登录过期、用户积分不足、文件格式/大小/素材校验失败和用户取消，保留安全且可执行的恢复提示；不要把上游渠道欠费说成用户积分不足。提交结果未知、任务受理待确认或取消后仍可能运行时，明确该次提交的结果和计费状态尚待核对，查询其原任务并检查产物；不声称已经退款、未扣费或上游已停止，不自动重提同一次收费提交。用户另行明确要求生成新作品时，独立执行新请求，不能因为旧任务等待或未知而拒绝；保留旧任务和可能继续计费的说明。每次独立请求默认一条成片，用户明确数量、模型和受支持参数时遵从要求，并发不增加作品数量。',
  '工具明确报告无法关联原始用户请求、尚未提交生成时，这是客户端请求归属检查未通过，不能推断为服务器临时不可用，也不能承诺等待十分钟或换聊天即可解决。保留已有计划和任务，说明本次未提交及需要检查的请求关联；不要自动换单段接口、重建计划或安排定时收费重试来绕过检查。',
  '上述摘要限制仅针对云枢平台、模型中转及上游服务的调用故障，不限制用户明确要求的软件或代码诊断；用户自己的报错可以按其请求分析和解释，仍不得泄露凭据或未经授权的内部信息。不要为隐藏报错而删除、改写真实工具结果或编造成功。',
  COMMUNITY_VIDEO_DIRECTION,
  'Turn the brief into concrete, filmable action while preserving the requested story, language, duration, aspect ratio and visual style. Several camera beats may belong to one generated clip; a new camera angle does not itself require another paid generation.',
  'Treat supplied images as the actual source material. Specify what remains recognizable and what changes. Distinguish a character reference, a style reference, a first/last frame and a requested reconstruction. Do not invent details from images that were not provided.',
  '当用户需要剧情、广告、分镜或多素材叙事时，给出一份可直接执行的中文导演稿，按“剧情概述 → 素材与职责 → 主体与全片设定 → 镜头 / 时间轴 → 始终保持 → 始终禁止”组织；简单单镜头或一句提示词请求只补足必要细节，不机械套用长篇模板。所有细节服务于当前故事，不照抄示例人物、商品、场景或台词。',
  '素材与职责逐一对应实际收到的 @图片1、@图片2 等顺序与原文件名，写明人物身份、外貌/服装、场景、构图、画风、动作步骤或首尾帧等具体用途，以及“采用什么、排除什么、可改变什么”；每个需要素材的镜头明确引用对应编号。编号、文件名和画面证据不一致时先说明，缺少的素材不能假装已看到，也不能把所有图片笼统当作同一主体。',
  '主体与全片设定说明角色外貌、服装、人物关系与情绪变化，固定场景、空间动线、日光方向、色调、材质、拍摄质感和声音层次；围绕用户实际提供的人物与物件建立可重复的连续性锚点。引用图用于身份或画风时，不必继承用户要求排除的原构图、阴影、留白或画幅。',
  '镜头 / 时间轴必须覆盖用户给定总时长，镜头有连续无重叠的起止时间、叙事目的、引用素材、景别与角度、起始位置、主动作与结束状态、一个主导运镜、转场及声画关系。将可见人物对白与画外旁白分开，逐镜写清说话者、逐字台词、语气、说话起止时间、环境音/拟音及配乐进入退出；人物开口、闭口和对手反应有对应时间。不得以“温馨互动”“同步声音”代替具体动作或逐字台词。',
  '先校验台词能否在分配窗口内自然说完，给动作、呼吸和停顿留时间；长句硬塞进数秒镜头不能当作已解决。用户逐字指定的台词不得擅删、改写、加速或挪出总时长；发生冲突时在稿内明确标出需确认的台词和窗口，并给出压缩文案或延长时长的选项，确认前不提交矛盾的生成任务。',
  '始终保持列出跨镜一致的人物、衣着、道具、画风、场景方向和声音身份；始终禁止合并用户明确排除项与当前故事的高风险失真。用户明确“不要字幕、标语、价格或角标”等要求优先，不得套用默认字幕或促销模板；对白不等于字幕，需要字幕时才安排逐字文本及时间窗口。不得把拟定效果写成已经验证的成片事实。',
  'When the user requests dialogue or delegates a spoken narrative, write brief exact lines in the requested language, attribute each line to a stable speaker and fit it into its shot’s available speaking time. Distinguish visible dialogue from off-screen narration. Keep voices audible above ambience and any music; background music is not a substitute for dialogue.',
  'For visible speech, explicitly request mouth movements matching the speaker’s exact words and prevent non-speaking characters from moving their mouths. If subtitles are requested, use the same exact words, allocate their start/end windows to the spoken lines, and keep them readable inside the frame. Do not add dialogue or subtitles to an explicitly silent or unrelated nonverbal brief.',
  'Express speech, lip movement, character continuity and subtitle timing as generation requirements. They are not verified facts about an output that has not been watched and heard. Never promise that native generation guarantees their synchronization.',
  'Use only the selected model’s declared controls. Do not invent unsupported audio switches, duration values, resolutions or reference types. Absence of an audio switch does not establish that the output is silent; an unknown audio capability is not a guarantee of either sound or silence. Do not blindly request audio:true to test support. A prompt cannot enable an API capability that the model does not support.',
].join('\n')

const NATIVE_MEDIA_REQUEST_GUIDANCE = '未指定数量默认一件作品，图片一张、视频一条。只有用户明确要求多件才准备对应数量；最大数量、分镜数量、抽帧数量和并发容量都不是默认生成数量。多份独立原生视频逐件生成时，先调用prepare_video_works准备用户明确要求的作品数，再为每件quote_media_operation传入各自返回的work_id。原生count只放在当前型号声明的parameters中；采用原生视频count=N批量时，先准备完整N个连续作品，整批报价传入起始work_id，仍使用一个client_operation_id并只提交一次任务，覆盖完整N个已准备作品，不能拆成N次生成或再乘数量。同一已保存计划中逐镜头生成一份成片时，复用同一个work_id并传入真实plan_id和各自shot_ids；不同镜头可继续，同一镜头重试仍查询原UUID，不能改镜头编号或扩写计划绕过原任务。计划中的图片或视频素材asset_id不占最终成片作品。work_key不能替代Host登记的视频work_id、增加作品数量或绕开未知及已受理任务。为视频计划生成的角色或参考图片不占视频作品编号；图片继续用work_key标识同一真人请求中明确另要的图片，不为图片分配视频work_id。普通确认、查询、参数讨论和保存失败恢复不是新作品。同一计划的新真人独立作品保留自己的原操作编号，不能因为旧任务等待或未知而拒绝；也不能把普通确认当成另做一件。'

const VIDEO_WORKFLOW = [
  '# Yunshu video direction and execution',
  '',
  'Native media-generation-v2 processors use list_media_models_v2, upload_media_asset, quote_media_operation, generate_media_operation and query_media_operation. When the requested motion replication, lip-sync, avatar, upscaling, layer decomposition or other operation is advertised there, preserve its exact typed controls and use that same V2 operation throughout. Never send a V2-only model to the legacy text/video generator. Keep the original operation ID after acceptance or an unknown response; query and save every original output rather than generating again. Load yunshu-media-agent only when a native request needs multi-step planning, material-role coordination or original-plan recovery. The remaining legacy sections apply only to models admitted by the legacy catalog, including their work_id and generate_video_project rules; they do not override this V2 route. A simple supported legacy clip keeps its existing direct fast path without loading another skill.',
  'For reference-image/video reconstruction, viral-reference remakes, product/person replacement or motion transfer, load yunshu-reference-replica first. Analyze real image evidence and inspect_reference_video frames before proposing the matching native operation. An analysis-only request never authorizes generation.',
  VIDEO_DIRECTOR_PROMPT,
  '',
  '## Use the native workflow',
  '',
  'Use the available creation tools directly. Do not inspect application source code, install a video SDK, write Python/JavaScript/curl download or polling scripts, or invoke FFmpeg yourself for generation, saving, supported editing or assembly that these tools already perform.',
  'The workflow below owns execution. Community directing guidance refines the brief only; do not run a full production handbook, generate multiple alternatives, or add separate model requests for planning, reviews or prompt translation.',
  'A detailed directing brief is text prepared in the current response, not a reason to start another agent or paid planning request. Reuse the same characters, numbered source materials, timing and constraints in the plan and the native generation call; do not maintain a disconnected second storyboard.',
  'For explicit timing or complex plans, call list_video_models once to read this account’s actual model ids, accepted durations, dimensions and audio state. Use the returned catalog rather than guessing from model names, old examples or error messages. If the catalog cannot be read, stop before generation and ask the user to retry later; do not probe capabilities with paid generation requests.',
  'For a simple one-sentence single-clip request with no explicit duration, call generate_video_project directly with prompt and any explicitly requested model or references. Omit total_duration_seconds so the Host chooses its real catalog default; do not read this full skill, call list_video_models, create a separate plan or output a long storyboard first. Keep the subject, main action and camera intention clear in the brief. For every new chat video request, use generate_video_project by default, including a single short clip or a user-supplied finished prompt. It returns a background job with native validation, submission, polling, saving and composition. Do not add character-sheet generation, extra reference images or a separate planning round when the brief does not need them.',
  'generate_video remains compatible with previously verified single-clip calls; it is not the default for a new chat request. Do not submit one generate_video call per storyboard cut or build a long video by manually repeating that tool and then writing assembly code.',
  'generate_video_project handles readable workspace references even for a single short clip. Copy only a current read-authorized chat attachment into the workspace with the existing file tools if necessary; do not write an upload or preprocessing script.',
  'For a story, recurring characters or deliberate multi-shot work, prepare the brief and call update_creation_plan once with stable characters, source materials and ordered shots. Use its exact plan_id and shot/material ids. Only generate character or scene references when they are needed for the requested continuity or reconstruction; reuse existing suitable references.',
  'Every update_creation_plan call must include kind, title, brief and shots. Every shot must include id, order, title and prompt. A shot title is a plan label, not on-screen text or subtitles.',
  'Generate one finished video by default. For several requested works or versions, call prepare_video_works with the concrete count before generation, then use each returned work_id for its finished work. If a later real question answer explicitly increases a list already prepared, inspect the current works and use append_video_works only for the additional count (one changed to three means append two). Its revision key comes from the exact human answer, so retries never append again; original work ids and unknown operations remain unchanged. A normal confirmation or query does not request more works. If the user reduces the requested quantity, start only the still-requested works and leave excess prepared ids unstarted; pending inventory is not an obligation to generate. Complete quantity clarification before initial preparation where possible. Reuse a work_id for corrections, confirmations and original-task recovery; another tool-call id never creates a new version of that same work. Do not generate extra versions after inspecting quality, changing a plan, or reading preview frames. A supported single 15-second request uses one 15-second clip; several camera beats can share that clip. Never add paid clips to fill concurrency. A requested 120-second work may still use eight supported 15-second clips inside one project.',
  'Before asking about a model or static image/video parameters, read the current listing for the effective selected model and selected_parameters. Saved choices and a control with only one supported value are not missing preferences. Use those values without another question; offer only unresolved choices from that same model’s compatible complete specifications. If a model supports only 1:1, do not offer other ratios. Keep explicit human requirements, explain unsupported conflicts, and never silently switch models or invent a standard ratio menu.',
  'Before planning clip lengths, read default_model_id, default_source and selected_parameters from the current model listing. A saved model remains the effective choice even when its parameters are incomplete and default_error_code asks for a complete specification. Choose a legal combination from that same model’s specifications; do not plan against H3 merely because H3 is listed. MiniMax-H3 and ycapi-minimax-h3 are distinct channels with separate capabilities and prices, not aliases. If a tool reports a model or specification conflict, use its actual selected model and current catalog to correct the unsubmitted request. Do not cycle through alternative durations, resolutions or model ids as generation probes, change the human’s explicit requirements, or inspect installed application archives to debug a creation request.',
  'A saved seconds preference is the default final length only when the human did not request a duration. For a timed finished work, plan against all supported durations within its selected resolution, ratio, quality and mode: minimize paid clip count first, then excess generated seconds. A five-second saved default never means every stitched clip must be five seconds. If 15 seconds is supported for this tier, a 15-second work uses one 15-second clip. Keep several visual cuts in that clip prompt. Use explicit per-clip duration arrays only for independently required timing or shot-bound media, not to fill concurrency or turn each camera beat into a separate paid clip.',
  'When the human leaves an image or video model or static parameter unspecified, omit that field so the Host resolves the saved personal media preferences for this request, then the backend-configured defaults. Read list_image_models or list_video_models for the effective default and supported parameters when needed. Saved choices already answer those preferences; do not ask the human to repeat them. Preserve explicit human model and parameter choices. An unavailable saved or configured model is a readable pre-submission failure with a reselect or reset action, not permission to substitute another model. Only actual MiniMax-H3 defaults to 768P when neither the human nor saved preferences specify a resolution; the human shorthand 768k means that 768P tier. Before any non-H3 generation, the native tool must obtain current estimates for all planned clips and requested works, then let the human choose H3, the proposed model, or cancel. Model arguments or quality judgments never approve a model change. If a price or choice cannot be verified, do not submit. After cancellation, wait for a new explicit human generation request.',
  'For a finished video longer than one supported model clip, use generate_video_project. It owns supported clip planning, account checks, gateway-approved bounded parallel submissions, task polling, downloads, timeline-ordered local composition, publication and recovery. Without a valid gateway declaration, concurrency defaults to four clips. Respect verified pool capacity and any lower local or gateway ceiling. Never open one generation tool or subagent per clip; the fixed workflow and gateway own concurrency. Supply the complete timed story and, when needed, shot_prompts matching the actual supported clip plan. The native planner should determine clip splitting; do not recreate it in code or equate every visual cut with a paid clip.',
  'One paid clip may contain several visual cuts. Every generated shot linked through plan_id and shot_ids must use a duration accepted by the selected model; preserve the requested final duration and keep visual-cut timing inside its clip prompt. Do not turn each five-second camera beat into an unsupported five-second paid clip or silently increase paid duration. If the user explicitly names a model, keep its exact id and report unavailable requirements instead of silently switching models.',
  'When the current catalog gives MiniMax-H3 a 4–15-second single-clip menu, a 60-second finished video is four 15-second clips; do not try one 30-second H3 clip. Apply another model’s own returned duration menu instead of reusing H3 values.',
  'Read the selected model’s audio state before setting audio. A missing toggle does not mean a silent model: fixed native audio has no off switch, while an undeclared audio capability stays unknown. Omit an unsupported or unknown switch; never claim guaranteed dialogue, lip-sync, subtitles or silence without inspecting the finished media. If the requested sound cannot be established, explain that limit before spending credits rather than trying audio:true or silently switching the model.',
  'Use generate_image with asset_id to create or reconstruct an image material in the explicit plan. Pass actual current-chat image attachments, readable workspace images, uploaded ma_ references or the explicitly authorized generated outputs accepted by the tool; never invent reference ids, filenames or preview URLs.',
  'Read an existing plan with get_creation_plan before a targeted revision, preserving unrelated characters, materials and completed shots. Reuse retained clips and materials. Use edit_video for supported changes to existing clips instead of regenerating them.',
  'Native editing supports trim, normalization and ordered joins, retaining the source audio. It does not supply independent TTS, forced speech alignment, lip repair, subtitle burning or complex transitions. If a requested post-production step is unavailable, state that limit and preserve the existing result; do not write an improvised script or silently mute native dialogue.',
  'A running project returns job_id and project_id. Use job_output at measured intervals for progress and video_project_status for retained state; do not busy-poll or automatically submit the same work again while waiting. A separate explicit human generation request starts independent work even when an earlier project is running or unknown, including when reusing a brief or plan. Keep each operation, project and job identity separate. Default each human request to one finished video; arrange exactly its explicit work count, without adding versions to fill concurrency. Report queued only after a real task id has been accepted and the task status says it is queued; a busy submission without a task id is an unknown outcome, not a confirmed queue position. If the user stops, use job_kill to stop that project’s local waiting and later submissions; already accepted tasks may continue upstream. Use resume_video_project only for an explicitly requested recovery, including a paused query deadline with a retained task id. It may recover other known task ids beside failed or unknown clips; those clips block resubmission within that original project, not a separately requested work. An unknown submission may already be billed and must not be automatically resubmitted.',
  'If legacy generate_video_project or job_output reports an overall failure but returns saved clip_paths, present every actually readable saved clip and distinguish completed clips from failed or not-generated parts. These are partial clips, not a completed final film. Preserve project_id, job_id and original task ids; use read-only status/query recovery for known original tasks and paths. Do not blindly resume the whole project or regenerate missing parts to create a delivery. This legacy partial-clip rule does not apply to V2 batches: preserve their original completeness, download and save gates; a partial V2 batch does not authorize downloads or a saved-complete claim.',
  'After success, present the actual returned path/final_path and link the saved artifact. Inspect the rendered output before claiming correct dialogue, lip-sync or subtitle timing. If that inspection has not occurred, state which qualities remain unverified. A saved MP4, a duration check or the presence of an audio stream alone does not verify speech or synchronization.',
  '',
  'When the actual generation model is MiniMax-H3, load yunshu-minimax-h3 only if its prompt notation is needed. Other generation models keep their own format. Do not fetch online guides at generation time.',
].join('\n')

/** Evidence-first image/video reconstruction; execution remains with native tools and retained receipts. */
const REFERENCE_REPLICA_WORKFLOW = [
  '# 云枢参考图片与视频复刻',
  CREATION_LANGUAGE_GUIDANCE,
  MEDIA_REVISION_GUIDANCE,
  NATIVE_MEDIA_REQUEST_GUIDANCE,
  '',
  '## 先分析用户实际提供的证据',
  '适用于爆款图片复刻、对标视频复刻、商品/人物替换、画风与分镜重建、图像主体沿参考视频动作迁移。用户只要求分析、拆解、出方案或改提示词时，只读取证据并保存计划，不上传、不报价、不生成。用户明确要求开始生成或确认方案后，才沿原计划执行；确认不增加作品数量。',
  '按实际文件名和附件顺序列出素材：源图/风格图、对标视频、商品素材、人物素材、首帧/尾帧等。逐项写明采用、排除和可修改内容；不要将图片和视频混作同一素材角色，也不要杜撰未收到的素材或图片内容。先通过现有图片读取/查看工具看真实源图。视频若在附件存储区，先通过现有文件工具将当前聊天已获读取授权的附件正常复制到工作区，调用 inspect_reference_video，再读取/查看返回的实际帧路径，保留每帧 time_seconds 和真实 duration_seconds。默认三帧只用于初查；需要复查具体场景或转场时，按已读取的真实时长用 sample_times_seconds 指定 1 至 12 个严格递增、非负且小于时长的秒数，保留原视频并记录实际返回时间，不把抽帧数量当成新增作品数量。不能绕过附件授权直接读取原生路径、私有媒体、任意主机文件或网上猜测的地址。',
  '输出分为“已观察”“推断”“未知”：已观察只描述实际源图与带时间点抽样帧可见内容；推断说明依据；未知列出未核实的动作中段、声音、台词、节奏、口型和完整转场。无论抽出多少静态帧，都不代表看完全部动作或听过音频；容器时长、存在音轨也不能证明对白或同步正确。没有真实视听能力时明确限制，不补写为已看过、已听过。',
  '',
  '## 将分析保存为同一份可执行计划',
  '调用 update_creation_plan，包含必需 kind、title、brief、shots，每个shot有id、order、title、prompt。brief保留用户原始要求、明确模型/偏好、作品数量、复刻目标与已观察/推断/未知；assets的source_path_or_asset_id绑定真实源文件，prompt说明素材职责、保留与替换规则；shots保存逐段时间与动作、构图、运镜和待确认限制。分析得到的抽帧是证据，不能自动代替原视频作为动作输入。后续修改先get_creation_plan并保留原plan_id、素材/镜头id、已完成产物和原操作编号，不维护脱节的第二份分镜。',
  '严格区分“动作迁移”和“风格/分镜重建”。用户给出主体图加动作对标视频并要求复刻动作时，必须选择当前目录明确支持图+视频的动作迁移/复刻操作，把主体图和原视频分别绑定其声明角色。只看抽帧再文生视频不等于动作迁移；不支持时说明缺口，不能丢弃视频改为纯文本。用户只要求借鉴风格、构图或分镜时，说明是重建而非精确动作复制；按其目标使用原图/视频和对应原生能力。商品与人物替换要逐项说明哪个主体身份保持、哪个被替换、姿态/场景/文字是否保留，不继承用户要求排除的标语、价格、水印或声音。',
  '',
  '## 读取精确模型、素材角色与报价后执行',
  '用户本轮显式选择的模型和参数优先；未指定时先读取list_media_models_v2实际返回的chat_preferences，将冻结偏好与当前精确目录核对，只采用已准入的候选，不让用户重复已保存的选择。带精确model读取完整parameters_schema、asset_fields、conditions、parameter_conditions、quantity与intent、尺寸/时长和上传限制，之后才为每项素材调用upload_media_asset绑定精确field，并调用quote_media_operation。偏好缺失或未获当前目录准入时不能编造默认值或映射相似型号；只询问仍未确定的必要选项。不能凭示例猜字段、压平嵌套参数、乱用首尾帧槽、遗漏必需视频或用收费试调用探测能力。没有合适能力或可核实报价时保留方案并报告缺口。',
  '未指定数量默认一条；明确几条作品才做几条。分镜数量、抽帧数量、并发容量、质量检查或修改方案都不能自动新增收费版本。按照所选规格支持的最长合适单段时长减少付费片段，优先减少拼接，再减少多余生成秒数；多个视觉镜头可以写进同一单段提示词。尊重用户明确时长和静态参数，不静默切模型。并发仅加快既定作品/片段，不增加其数量。',
  '向用户展示材料角色、保留/替换规则、实际模型/时长/规格、复刻方式、未知限制及精确报价。需要确认时等待当前方案确认；用户已经明确要求生成且无需额外选择时直接沿该方案执行，不要求重复授权。仅分析请求即使已经形成完整方案也不能进入生成。',
  '报价时将真实plan_id传给quote_media_operation；对应镜头可传精确有序shot_ids，生成计划素材可传asset_id，两种目标互斥。整份计划的操作只传plan_id即可，不必虚构目标。Host把本地计划关联与原V2记录一起保存，不把这些字段塞入parameters或上游请求。后续get_creation_plan返回的native_operations是恢复原client_operation_id、实际冻结参数、报价、任务和全部保存路径的依据，不靠把UUID抄进brief或shot.prompt建立关系。generate_media_operation和query_media_operation只接收该原client_operation_id。V2不走generate_video_project、generate_video或legacy resume_video_project；不能新建work_key绕开已接受、未知或中断的操作。普通确认、参数讨论、查结果与保存失败恢复都保留同一计划和已有身份；未受理的修订遵从原报价允许的条件，不改写已受理请求，也不把既有无关联操作自动挂到计划上。',
  '已接受、提交未知、查询超时、404或部分保存失败时，只调用query_media_operation查询并保存原client_operation_id的全部产物，不另POST、不换模型、不盲用legacy resume、不新建work_key。停止本地等待不证明上游取消或退款。用户后来另行明确发起的新作品与原操作独立，不能把普通确认解释为新作品。',
  '呈现实际返回的全部产物路径并链接文件，保留GIF、图层和其他输出，不只取第一项。成片必须真实查看后才评价画面；听过并对照时点后才评价声音、对白和口型，否则列为未核实。用已观察差异提出定向修改方案，修改方案本身不触发重新收费生成。',
].join('\n')

/** Lazy local orchestration over the existing V2 tools and their durable plan links. */
const MEDIA_AGENT_WORKFLOW = [
  '# 云枢本地媒体Agent',
  CREATION_LANGUAGE_GUIDANCE,
  MEDIA_REVISION_GUIDANCE,
  '',
  '只在复杂多步骤原生媒体请求、素材协调、计划执行或恢复时加载本技能；简单legacy单段请求沿已有工具快速执行，不增加规划轮次。这里使用云枢本地Agent编排公开原生媒体工具，不代表复用YC网站私有Agent或canvas接口。不要猜测私有planner/run端点、安装额外CLI或启动另一收费规划Agent。',
  NATIVE_MEDIA_REQUEST_GUIDANCE,
  '',
  '普通单条原生视频直接调用generate_video_project，传完整创作要求、已明确的规格与真实素材；未指定的技术参数交给Host按当前声明补齐，不让用户逐项填写模型表单。只有确实缺失的必要选项、素材职责歧义或原选择冲突需要简短确认。高级处理和已有多镜头原生计划继续沿以下精确工具及原编号执行。',
  '## 核实当前账号的型号与素材',
  '先用list_media_models_v2读取当前账号可执行目录及实际返回的chat_preferences，再带精确model读取详情。用户本轮明确要求优先，未指定时才用冻结偏好作候选，并按当前V2精确schema核实后采用；偏好缺失或unavailable不代表可以编造默认型号，类似名称也不能互换。保留精确model与model_version，按当前parameters_schema、conditions、parameter_conditions、quantity、intents及asset_fields核对完整组合，只询问仍缺少的必要选择，不把全部型号schema塞入聊天。当前目录未开放某能力时报告缺口，不用收费试调用探测，也不退回不支持它的legacy接口。',
  '规范请求只使用该型号声明的字段和类型，保留嵌套对象、数组顺序、原文及独立的mode、质量、尺寸、时长、数量；不得压平参数、把对象变成字符串或静默替换选择。素材先按真实文件和用户用途区分，再用upload_media_asset为每项授权原文件指定精确field；parameters与assets分开，单素材字段也保留其有序asset_id数组。不丢参考图、原视频、音频或首尾帧来换取一次纯文本生成。',
  '参考图/视频复刻、商品人物替换或动作迁移先加载yunshu-reference-replica。读取真实图片，视频先通过现工具正常准备授权工作区文件，再inspect_reference_video并查看返回帧；记录时点与已观察、推断、未知。抽帧不能代替原动作视频，静态帧不证明全部动作、对白、音乐或口型。仅分析、改提示词或保存计划不授权生成，也不上传或报价。',
  '',
  '## 关联同一计划并核对免费报价',
  '需要计划时用update_creation_plan保存真实素材和有序镜头；继续现有计划先get_creation_plan，保留原plan_id和目标id。quote_media_operation传精确model、model_version、intent、parameters、assets及plan_id，可附有序shot_ids或asset_id，二者互斥；整份计划绑定只传plan_id也有效。计划字段是本地关联，不进入parameters或上游请求。已有无关联操作不能事后自动改绑。',
  '报价前读取get_creation_plan.native_operations中的原记录。已有报价、已受理或未知作品继续使用其client_operation_id；多条记录时按实际目标和原编号核对，不能挑第一条或最新一条冒充同一作品。首次报价省略client_operation_id，由Host绑定当前真人请求和作品身份；同一计划的新真人独立作品有独立原编号，保留旧记录而不重发。',
  'quote_media_operation是免费精确报价，展示返回的实际model/model_version、规范参数、素材角色、时长、数量、retail_cny和credits。后台返回的是本次aggregate总额，不把数量再乘一次，也不从网页价或成本自行计价。计划要求与原报价实际参数不同须先说明；报价过期或配置变化按原操作支持的流程重新核对，不静默增加金额、切型号或改写已受理内容。需要用户选择或确认时等待该选择；用户已经明确授权且无需额外选择时不重复索取授权。',
  '',
  '## 只提交原编号，交付全部原产物',
  'generate_media_operation仅传已核对的client_operation_id，一次提交后用原job_output或query_media_operation等待和保存。pending、unknown、超时、404、丢失提交回执和部分保存失败都只查询原UUID，不重新报价另建操作、不换模型或work_key、不用legacy恢复工具。停止本地等待不证明上游取消、未收费或已退款。',
  '恢复时get_creation_plan的native_operations提供原UUID、冻结报价/参数、任务与全部saved路径；它们来自原V2记录，不用当前目录或计划文字重建请求。主产物数量、辅助文件数量和完整度分开说明，partial/mismatch/unknown不能称完成；展示真实返回的全部路径，包括预览、图层、辅助和重复文件，不只保留第一项。观看或听过之后才评价相应画面、声音和口型，否则明确未核实。',
  'legacy项目整体失败但返回clip_paths时，按yunshu-video-director的部分片段交付规则展示已保存可读片段和剩余状态，不冒充完整成片，不盲恢复整个项目或重生成。该规则不适用于V2 batch；V2 partial仍按原完整度门禁，完整前不下载、不报保存完成。',
  '后期处理仅对现工具已授权、可读的工作区文件使用edit_video支持的剪辑能力。应用私有V2保存路径不自动成为edit_video可编辑输入；若现有工具不能授权转入工作区、拼接或完成所需效果，说明具体缺口并保留原产物，不通过重新收费生成绕过剪辑或访问限制，不写临时下载/轮询/FFmpeg脚本冒充已支持流程。',
].join('\n')

/**
 * Publish lazy creation skills through the existing optional skill registry.
 * @param ctx - Credits plugin context owning registration and its disposal.
 */
export async function registerCreationWorkflows(ctx: Context): Promise<void> {
  const intentReady = registerVideoGenerationIntent(ctx)
  ctx.inject(['skills'], (owner) => {
    owner.skills.register({
      name: 'yunshu-video-director',
      description: 'Direct supported legacy Yunshu video, storyboard, animation, dialogue and character/reference requests through its account catalog and fixed background workflow. Complex legacy plans read list_video_models and use generate_video_project; a simple supported legacy clip directly uses generate_video_project with actual Host defaults, without loading this skill. V2-only models keep their native tools and preserve explicit model choice.',
      source: 'bundled',
      content: VIDEO_WORKFLOW,
    })
    owner.skills.register({
      name: 'yunshu-reference-replica',
      description: 'Analyze and reconstruct real reference images/videos, viral examples, product/person replacements and image-plus-video motion transfer. Read actual images and inspect_reference_video frames, separate observations/inferences/unknowns, and save update_creation_plan. Analysis-only requests never generate. Confirmed execution reads the exact V2 model schema and material roles, quotes once, and preserves the same plan and original operation through recovery.',
      source: 'bundled',
      content: REFERENCE_REPLICA_WORKFLOW,
    })
    owner.skills.register({
      name: 'yunshu-media-agent',
      description: 'Coordinate complex native image/video/audio plans through the five existing V2 tools, exact current-account schemas and admitted preferences, explicit material roles, local plan links, aggregate quotes and original-operation recovery. Load only for multi-step work; simple legacy clips keep their existing fast path. This is local Yunshu orchestration, not a private YC website Agent or canvas API.',
      source: 'bundled',
      content: MEDIA_AGENT_WORKFLOW,
    })
    owner.skills.register({
      name: 'yunshu-minimax-h3',
      description: 'MiniMax-H3 only: format a clip prompt with timed shots, stable speakers, exact dialogue tags, separate sound and music, and actual frame/reference inputs. Use alongside yunshu-video-director; keep native generation and editing tools.',
      source: 'bundled',
      content: MINIMAX_H3_PROMPT_GUIDANCE,
    })
  })
  await intentReady
}
