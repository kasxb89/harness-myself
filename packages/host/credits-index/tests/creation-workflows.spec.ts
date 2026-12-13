import { Context } from '@deepseek-ai/cordis'
import SkillRegistry from '@deepseek-ai/dsh-skill'
import { afterEach, expect, it } from 'vitest'
import { CREATION_LANGUAGE_GUIDANCE, registerCreationWorkflows, VIDEO_DIRECTOR_PROMPT, VIDEO_REQUEST_GUIDANCE } from '../src/creation-workflows.ts'
import { COMMUNITY_VIDEO_DIRECTION } from '../src/creation-director-knowledge.ts'
import { MINIMAX_H3_PROMPT_GUIDANCE } from '../src/video-prompt-format.ts'

let ctx: Context | undefined
afterEach(async () => { await ctx?.fiber.dispose() })

it('publishes four lazy creation skills and removes them with their owner', async () => {
  ctx = new Context()
  await ctx.plugin(SkillRegistry)
  const fiber = ctx.plugin(registerCreationWorkflows)
  await fiber.await()
  const summaries = (await ctx.skills.snapshot()).skills
  expect(summaries.map(skill => skill.name).toSorted()).toEqual(['yunshu-media-agent', 'yunshu-minimax-h3', 'yunshu-reference-replica', 'yunshu-video-director'])
  for (const summary of summaries) {
    expect(summary).toMatchObject({ source: 'bundled', invocation: { modelInvocable: true, userInvocable: true } })
    expect(summary).not.toHaveProperty('content')
  }
  for (const name of ['yunshu-video-director', 'yunshu-reference-replica', 'yunshu-media-agent']) {
    const content = (await ctx.skills.get(name))?.content
    expect(content).toContain('沿用原主体、情节、参考素材及未修改的约束')
    expect(content).toContain('30秒视频改成“2*15的吧”指两条各15秒')
    expect(content).toContain('全部作品合计费用和余额')
    expect(content).toContain('已受理或结果未知时只按原任务编号查询')
  }
  const skill = await ctx.skills.get('yunshu-video-director')
  expect(skill?.content).toContain(VIDEO_DIRECTOR_PROMPT)
  expect(skill?.content).toContain(CREATION_LANGUAGE_GUIDANCE)
  expect(skill?.content).toContain(VIDEO_REQUEST_GUIDANCE)
  expect(skill?.content).toContain('Saved choices and a control with only one supported value are not missing preferences')
  expect(skill?.content).toContain('If a model supports only 1:1, do not offer other ratios')
  expect(skill?.content).toContain(COMMUNITY_VIDEO_DIRECTION)
  expect(skill?.content).not.toContain(MINIMAX_H3_PROMPT_GUIDANCE)
  await expect(`${skill?.content}\n`).toMatchFileSnapshot('./expected/video-director-skill.md')
  const h3 = await ctx.skills.get('yunshu-minimax-h3')
  expect(h3?.content).toBe(MINIMAX_H3_PROMPT_GUIDANCE)
  await expect(`${h3?.content}\n`).toMatchFileSnapshot('./expected/minimax-h3-skill.md')
  const replica = await ctx.skills.get('yunshu-reference-replica')
  await expect(`${replica?.content}\n`).toMatchFileSnapshot('./expected/reference-replica-skill.md')
  expect(replica?.content).toContain('仅分析请求即使已经形成完整方案也不能进入生成')
  expect(replica?.content).toContain('只看抽帧再文生视频不等于动作迁移')
  expect(replica?.content).toContain('不能新建work_key绕开已接受、未知或中断的操作')
  expect(replica?.content).toContain('plan_id')
  expect(replica?.content).toContain('native_operations')
  expect(replica?.content).not.toContain('将它记回原计划brief或对应shot.prompt')
  const media = await ctx.skills.get('yunshu-media-agent')
  expect(media?.content).toBeDefined()
  await expect(`${media?.content}\n`).toMatchFileSnapshot('./expected/media-agent-skill.md')
  await fiber.dispose()
  expect(await ctx.skills.get('yunshu-video-director')).toBeUndefined()
  expect(await ctx.skills.get('yunshu-minimax-h3')).toBeUndefined()
  expect(await ctx.skills.get('yunshu-reference-replica')).toBeUndefined()
  expect(await ctx.skills.get('yunshu-media-agent')).toBeUndefined()
  expect((await ctx.skills.snapshot()).skills).toEqual([])
})

it('registers when the shared skill registry becomes available after the credits workflow', async () => {
  ctx = new Context()
  const fiber = ctx.plugin(registerCreationWorkflows)
  await ctx.plugin(SkillRegistry)
  await fiber.await()
  expect((await ctx.skills.snapshot()).skills.map(skill => skill.name).toSorted())
    .toEqual(['yunshu-media-agent', 'yunshu-minimax-h3', 'yunshu-reference-replica', 'yunshu-video-director'])
})

it('loads native media orchestration only on demand with real plan links and retained operation recovery', async () => {
  ctx = new Context()
  await ctx.plugin(SkillRegistry)
  await ctx.plugin(registerCreationWorkflows)
  const summaries = (await ctx.skills.snapshot()).skills
  const summary = summaries.find(skill => skill.name === 'yunshu-media-agent')
  expect(summary).toBeDefined()
  expect(summary?.description).toContain('simple legacy')
  const content = (await ctx.skills.get('yunshu-media-agent'))?.content
  expect(content).toBeDefined()
  for (const tool of ['list_media_models_v2', 'upload_media_asset', 'quote_media_operation', 'generate_media_operation', 'query_media_operation']) {
    expect(content).toContain(tool)
  }
  for (const requirement of ['chat_preferences', 'parameters_schema', 'parameter_conditions', 'asset_fields',
    'plan_id', 'shot_ids', 'asset_id', 'native_operations', 'client_operation_id', 'retail_cny', 'yunshu-reference-replica']) {
    expect(content).toContain(requirement)
  }
  expect(content).toContain('未指定数量默认一件作品')
  expect(content).toContain('不把数量再乘一次')
  expect(content).toContain('仅分析、改提示词或保存计划不授权生成')
  expect(content).toContain('不代表复用YC网站私有Agent或canvas接口')
  expect(content).toContain('应用私有V2保存路径不自动成为edit_video可编辑输入')
  expect(content).toContain('不通过重新收费生成绕过剪辑或访问限制')
  expect(content).toContain('同一计划的新真人独立作品')
  expect(content).toContain('legacy项目整体失败但返回clip_paths')
  expect(content).toContain('V2 partial仍按原完整度门禁，完整前不下载、不报保存完成')
  expect(content).toContain('prepare_video_works')
  expect(content).toContain('work_id')
  expect(VIDEO_DIRECTOR_PROMPT).not.toContain('yunshu-media-agent')
  const director = (await ctx.skills.get('yunshu-video-director'))?.content
  expect(director).toContain('The remaining legacy sections apply only to models admitted by the legacy catalog')
})

it('keeps native execution fast paths and rejects script fallbacks beyond supported post-production', async () => {
  ctx = new Context()
  await ctx.plugin(SkillRegistry)
  await ctx.plugin(registerCreationWorkflows)
  const content = (await ctx.skills.get('yunshu-video-director'))?.content
  expect(content).toContain('For explicit timing or complex plans, call list_video_models once')
  expect(content).toContain('For every new chat video request, use generate_video_project by default, including a single short clip')
  expect(content).toContain('generate_video remains compatible with previously verified single-clip calls; it is not the default for a new chat request.')
  expect(content).toContain('Do not add character-sheet generation, extra reference images or a separate planning round')
  expect(content).toContain('generate_video_project handles readable workspace references even for a single short clip.')
  expect(content).toContain('For a finished video longer than one supported model clip, use generate_video_project.')
  expect(content).toContain('Without a valid gateway declaration, concurrency defaults to four clips.')
  expect(content).toContain('Respect verified pool capacity and any lower local or gateway ceiling.')
  expect(content).not.toContain('Older gateways remain serial')
  expect(content).toContain('Every update_creation_plan call must include kind, title, brief and shots.')
  expect(content).toContain('Every shot must include id, order, title and prompt.')
  expect(content).toContain('A shot title is a plan label, not on-screen text or subtitles.')
  expect(content).toContain('Do not inspect application source code, install a video SDK, '
    + 'write Python/JavaScript/curl download or polling scripts, or invoke FFmpeg yourself')
  expect(content).toContain('It does not supply independent TTS, forced speech alignment, lip repair, subtitle burning or complex transitions.')
  expect(content).toContain('state that limit and preserve the existing result; do not write an improvised script')
  expect(content).toContain('When the actual generation model is MiniMax-H3, load yunshu-minimax-h3 only if its prompt notation is needed.')
  expect(content).toContain('Do not fetch online guides at generation time.')
  expect(content).toContain('One paid clip may contain several visual cuts.')
  expect(content).toContain('do not try one 30-second H3 clip')
  expect(content).toContain('60-second finished video is four 15-second clips')
  expect(content).toContain('instead of silently switching models')
  expect(content).toContain('A missing toggle does not mean a silent model')
  expect(content).toContain('a busy submission without a task id is an unknown outcome, not a confirmed queue position')
  expect(content).toContain('If the user stops, use job_kill')
  expect(content).toContain('If legacy generate_video_project or job_output reports an overall failure but returns saved clip_paths')
  expect(content).toContain('present every actually readable saved clip')
  expect(content).toContain('distinguish completed clips from failed or not-generated parts')
  expect(content).toContain('Do not blindly resume the whole project or regenerate missing parts to create a delivery.')
  expect(content).toContain('This legacy partial-clip rule does not apply to V2 batches')
})

it('gives narrative briefs explicit material responsibilities, executable timing and user-owned exclusions', () => {
  expect(VIDEO_DIRECTOR_PROMPT).toContain('剧情概述 → 素材与职责 → 主体与全片设定 → 镜头 / 时间轴 → 始终保持 → 始终禁止')
  expect(VIDEO_DIRECTOR_PROMPT).toContain('实际收到的 @图片1、@图片2 等顺序与原文件名')
  expect(VIDEO_DIRECTOR_PROMPT).toContain('采用什么、排除什么、可改变什么')
  expect(VIDEO_DIRECTOR_PROMPT).toContain('每个需要素材的镜头明确引用对应编号')
  expect(VIDEO_DIRECTOR_PROMPT).toContain('角色外貌、服装、人物关系与情绪变化')
  expect(VIDEO_DIRECTOR_PROMPT).toContain('起始位置、主动作与结束状态')
  expect(VIDEO_DIRECTOR_PROMPT).toContain('说话者、逐字台词、语气、说话起止时间')
  expect(VIDEO_DIRECTOR_PROMPT).toContain('用户逐字指定的台词不得擅删、改写、加速或挪出总时长')
  expect(VIDEO_DIRECTOR_PROMPT).toContain('确认前不提交矛盾的生成任务')
  expect(VIDEO_DIRECTOR_PROMPT).toContain('不得套用默认字幕或促销模板')
  expect(VIDEO_DIRECTOR_PROMPT).toContain('简单单镜头或一句提示词请求只补足必要细节')
})

it('keeps platform failure narration safe while preserving diagnostic tasks and unknown paid outcomes', () => {
  expect(VIDEO_DIRECTOR_PROMPT).toContain('面向用户的回复和进度只给安全的简体中文摘要')
  expect(VIDEO_DIRECTOR_PROMPT).toContain('连接中断和超时不能证明是用户本地、网络、平台或上游的问题')
  expect(VIDEO_DIRECTOR_PROMPT).toContain('原因未确认时明确尚未确认，不一概称为服务器错误')
  expect(VIDEO_DIRECTOR_PROMPT).toContain('原始 HTTP 状态或响应正文、JSON 错误对象、英文错误码、堆栈、请求标识、内部文件路径、密钥或令牌')
  expect(VIDEO_DIRECTOR_PROMPT).toContain('真实工具结果与诊断记录保留原样')
  expect(VIDEO_DIRECTOR_PROMPT).toContain('工具参数及协议字段仍按工具要求填写')
  expect(VIDEO_DIRECTOR_PROMPT).toContain('产品登录过期、用户积分不足、文件格式/大小/素材校验失败和用户取消')
  expect(VIDEO_DIRECTOR_PROMPT).toContain('不要把上游渠道欠费说成用户积分不足')
  expect(VIDEO_DIRECTOR_PROMPT).toContain('查询其原任务并检查产物')
  expect(VIDEO_DIRECTOR_PROMPT).toContain('不自动重提同一次收费提交')
  expect(VIDEO_DIRECTOR_PROMPT).toContain('不限制用户明确要求的软件或代码诊断')
  expect(VIDEO_DIRECTOR_PROMPT).toContain('不要为隐藏报错而删除、改写真实工具结果或编造成功')
  expect(VIDEO_DIRECTOR_PROMPT).toContain('这是客户端请求归属检查未通过，不能推断为服务器临时不可用')
  expect(VIDEO_DIRECTOR_PROMPT).toContain('不要自动换单段接口、重建计划或安排定时收费重试来绕过检查')
})
