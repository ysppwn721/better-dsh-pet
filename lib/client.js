/**
 * ============================================================================
 * better-dsh-pet 浏览器半侧（browser half）—— 设置卡片
 * ============================================================================
 *
 * 桌面宠物本体已迁移到独立的 Electron Helper 窗口，不再在 DSH 网页里浮动。
 * 浏览器半侧现在只负责在 DSH 设置页提供一个“大肥鱼”配置卡片，通过
 * /plugins/better-dsh-pet/config 读写宿主配置。
 *
 * ============================================================================
 */
window.__ModuleLoader__.load({
  id: 'better-dsh-pet',
  factory: (require) => {
    const module = { exports: {} }
    const exports = module.exports
    const React = require('react')
    const { useEffect, useRef, useState } = React
    const h = React.createElement
    const CONFIG_ENDPOINT = '/plugins/better-dsh-pet/config'
    const FESTIVAL_PLAY_ENDPOINT = '/plugins/better-dsh-pet/festival'

    const cardStyle = {
      listStyle: 'none', border: '1px solid var(--border-color, #d8d8d8)', borderRadius: 12,
      padding: 16, background: 'var(--surface-color, transparent)', display: 'grid', gap: 14,
    }
    const rowStyle = { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 20 }
    const selectStyle = { minWidth: 120, padding: '6px 10px', borderRadius: 8 }
    const BUBBLE_STATE_OPTIONS = [
      ['IDLE', '空闲'],
      ['THINKING', '思考中'],
      ['WORKING', '工作中'],
      ['WAITING', '等待确认'],
      ['SUCCESS', '完成'],
      ['ERROR', '错误'],
    ]
    const bubbleGridStyle = {
      display: 'grid', gridTemplateColumns: 'repeat(3, auto)', gap: '6px 14px',
      padding: '10px 12px', border: '1px solid var(--border-color, #d8d8d8)', borderRadius: 8,
    }
    const festivalButtonStyle = {
      minWidth: 120,
      padding: '7px 12px',
      border: '1px solid var(--border-color, #d8d8d8)',
      borderRadius: 8,
      background: 'var(--surface-color, #fff)',
      cursor: 'pointer',
    }
    const LUNAR_DATE_FORMAT = new Intl.DateTimeFormat('zh-CN-u-ca-chinese', { month: 'numeric', day: 'numeric' })
    const LUNAR_MONTH_NAMES = ['正月', '二月', '三月', '四月', '五月', '六月', '七月', '八月', '九月', '十月', '冬月', '腊月']
    const FESTIVAL_DEFS = [
      { id: 'solar-new-year', calendar: 'solar', label: '元旦', month: 1, day: 1 },
      { id: 'lunar-spring-festival', calendar: 'lunar', label: '春节', month: '正月', day: 1 },
      { id: 'lunar-lantern', calendar: 'lunar', label: '元宵节', month: '正月', day: 15 },
      { id: 'solar-labor', calendar: 'solar', label: '劳动节', month: 5, day: 1 },
      { id: 'solar-childrens', calendar: 'solar', label: '儿童节', month: 6, day: 1 },
      { id: 'lunar-dragon-boat', calendar: 'lunar', label: '端午节', month: '五月', day: 5 },
      { id: 'lunar-qixi', calendar: 'lunar', label: '七夕节', month: '七月', day: 7 },
      { id: 'lunar-mid-autumn', calendar: 'lunar', label: '中秋节', month: '八月', day: 15 },
      { id: 'lunar-double-ninth', calendar: 'lunar', label: '重阳节', month: '九月', day: 9 },
      { id: 'lunar-laba', calendar: 'lunar', label: '腊八节', month: '腊月', day: 8 },
      { id: 'solar-national', calendar: 'solar', label: '国庆节', month: 10, day: 1 },
      { id: 'solar-christmas', calendar: 'solar', label: '圣诞节', month: 12, day: 25 },
    ]

    function parseLunarNumber(value) {
      const text = String(value || '').replace(/[年月日\s]/g, '').replace(/^初/, '')
      if (!text) return 0
      if (/^\d+$/.test(text)) return Number(text)
      if (text === '正') return 1
      if (text === '冬') return 11
      if (text === '腊') return 12
      const digits = { 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 }
      if (text.startsWith('廿')) return 20 + (digits[text.slice(1)] || 0)
      if (text.startsWith('卅')) return 30 + (digits[text.slice(1)] || 0)
      const tenIndex = text.indexOf('十')
      if (tenIndex >= 0) {
        const tens = tenIndex === 0 ? 1 : (digits[text.slice(0, tenIndex)] || 0)
        const ones = digits[text.slice(tenIndex + 1)] || 0
        return tens * 10 + ones
      }
      return digits[text] || 0
    }

    function normalizeLunarMonth(value) {
      const raw = String(value || '').trim()
      const leap = raw.startsWith('闰')
      const text = leap ? raw.slice(1) : raw
      const number = parseLunarNumber(text)
      const name = LUNAR_MONTH_NAMES[number - 1] || text
      return leap ? `闰${name}` : name
    }

    function getLunarDateParts(date = new Date()) {
      const parts = {}
      for (const part of LUNAR_DATE_FORMAT.formatToParts(date)) {
        if (part.type !== 'literal') parts[part.type] = part.value
      }
      return {
        month: normalizeLunarMonth(parts.month || ''),
        day: parseLunarNumber(parts.day || 0),
      }
    }

    function isLunarNewYearsEve(date = new Date()) {
      const today = getLunarDateParts(date)
      if (today.month !== '腊月') return false
      const tomorrow = new Date(date)
      tomorrow.setDate(tomorrow.getDate() + 1)
      const next = getLunarDateParts(tomorrow)
      return next.month === '正月' && next.day === 1
    }

    function getTodayFestival(date = new Date()) {
      const solarKey = `${date.getMonth() + 1}-${date.getDate()}`
      const lunar = getLunarDateParts(date)
      if (isLunarNewYearsEve(date)) {
        return { id: 'lunar-new-years-eve', label: '除夕' }
      }
      return FESTIVAL_DEFS.find((festival) => {
        if (festival.calendar === 'solar') return solarKey === `${festival.month}-${festival.day}`
        return normalizeLunarMonth(festival.month) === lunar.month && festival.day === lunar.day
      }) || null
    }

    function Field({ label, hint, children }) {
      return h('label', { style: rowStyle },
        h('span', null,
          h('span', { style: { display: 'block', fontWeight: 600 } }, label),
          h('small', { style: { display: 'block', opacity: 0.65, marginTop: 3 } }, hint),
        ),
        children,
      )
    }

    function BubbleStatePicker({ value, disabled, onChange }) {
      const selected = Array.isArray(value) ? value : []
      const toggle = (state, checked) => {
        const next = new Set(selected)
        if (checked) next.add(state)
        else next.delete(state)
        onChange([...next])
      }
      return h('div', { style: bubbleGridStyle },
        ...BUBBLE_STATE_OPTIONS.map(([state, label]) =>
          h('label', { key: state, style: { display: 'flex', alignItems: 'center', gap: 4 } },
            h('input', {
              type: 'checkbox', checked: selected.includes(state), disabled,
              onChange: (event) => toggle(state, event.target.checked),
            }),
            label,
          ),
        ),
      )
    }

    function PetSettingsCard() {
      const [status, setStatus] = useState('loading')
      const [value, setValue] = useState({})
      const [sizeDraft, setSizeDraft] = useState(null)
      const [drafts, setDrafts] = useState({})
      const [busy, setBusy] = useState(false)
      const [festivalStatus, setFestivalStatus] = useState('')
      const [now, setNow] = useState(() => Date.now())
      const patchSeq = useRef(0)
      const sliderTimers = useRef(new Map())
      const writable = status === 'ready' && !busy
      const todayFestival = getTodayFestival(new Date(now))

      useEffect(() => {
        let active = true
        fetch(CONFIG_ENDPOINT, { cache: 'no-store' })
          .then(async (response) => {
            if (!response.ok) throw new Error(`settings request failed: ${response.status}`)
            return response.json()
          })
          .then((next) => { if (active) { setValue(next); setStatus('ready') } })
          .catch(() => { if (active) setStatus('unavailable') })
        return () => {
          active = false
          for (const timer of sliderTimers.current.values()) clearTimeout(timer)
          sliderTimers.current.clear()
        }
      }, [])

      useEffect(() => {
        const update = () => setNow(Date.now())
        window.addEventListener('focus', update)
        const timer = setInterval(update, 60 * 1000)
        return () => {
          window.removeEventListener('focus', update)
          clearInterval(timer)
        }
      }, [])

      const write = async (field, next) => {
        const seq = ++patchSeq.current
        setBusy(true)
        try {
          const response = await fetch(CONFIG_ENDPOINT, {
            method: 'PATCH',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ [field]: next }),
          })
          if (!response.ok) throw new Error(`settings write failed: ${response.status}`)
          const updated = await response.json()
          if (seq === patchSeq.current) {
            setValue(updated)
            setStatus('ready')
          }
        } catch {
          if (seq === patchSeq.current) setStatus('unavailable')
        } finally {
          if (seq === patchSeq.current) setBusy(false)
        }
      }

      // Commit text on blur so IME composition and a trailing separator survive typing.
      const textField = (key, format, parse) => ({
        value: drafts[key] ?? format(value[key]),
        onChange: (event) => {
          const text = event.target.value
          setDrafts((prev) => ({ ...prev, [key]: text }))
        },
        onBlur: () => {
          if (drafts[key] === undefined) return
          void write(key, parse(drafts[key]))
          setDrafts((prev) => {
            const next = { ...prev }
            delete next[key]
            return next
          })
        },
      })
      const listField = (key) => textField(key,
        (items) => (items || []).join(', '),
        (text) => text.split(/[,\n]|，(?!吃什么)/u).map((item) => item.trim()).filter(Boolean))

      const writeSlider = (field, next) => {
        setValue((prev) => ({ ...prev, [field]: next }))
        patchSeq.current += 1
        const pending = sliderTimers.current.get(field)
        if (pending) clearTimeout(pending)
        const timer = setTimeout(() => {
          sliderTimers.current.delete(field)
          void write(field, next)
        }, 250)
        sliderTimers.current.set(field, timer)
      }

      const playFestival = async () => {
        const festival = getTodayFestival()
        if (!festival || value.holidayEnabled !== true) return
        setBusy(true)
        setFestivalStatus('')
        try {
          const response = await fetch(FESTIVAL_PLAY_ENDPOINT, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ festivalId: festival.id }),
          })
          if (!response.ok) throw new Error(`festival request failed: ${response.status}`)
          setFestivalStatus('已发送到桌宠')
        } catch {
          setFestivalStatus('播放请求失败')
        } finally {
          setBusy(false)
        }
      }

      return h('li', { style: cardStyle, 'data-testid': 'better-dsh-pet-settings' },
        h('div', null,
          h('strong', { style: { fontSize: 16 } }, 'Better DSH Pet（大肥鱼增强版）'),
          h('p', { style: { margin: '5px 0 0', opacity: 0.72 } }, '由 better-dsh-pet 提供：独立桌面气泡，DSH 状态联动、余额、番茄钟、吐槽、自定义动作。'),
        ),
        status === 'unavailable'
          ? h('span', { role: 'status' }, 'Better DSH Pet 设置尚未连接到 DSH Host。')
          : status === 'loading'
          ? h('span', null, '正在读取设置…')
          : h(React.Fragment, null,
            h(Field, { label: '启用 Better DSH Pet', hint: '关闭后立即退出桌面气泡；重新开启无需单独启动程序。' },
              h('input', {
                type: 'checkbox', checked: value.enabled !== false, disabled: !writable,
                onChange: (event) => void write('enabled', event.target.checked),
              }),
            ),
            h(Field, { label: '角色大小', hint: `${Math.round((value.scale ?? 1) * 100)}%` },
              h('input', {
                type: 'range', min: 0.7, max: 1.4, step: 0.05, value: value.scale ?? 1,
                disabled: status !== 'ready',
                onChange: (event) => void writeSlider('scale', Number(event.target.value)),
              }),
            ),
            h(Field, { label: '宠物宽度（px）', hint: '基础尺寸，实时生效；会自动按 10 的倍数保存。' },
              h('input', {
                type: 'number', min: 100, max: 1000, step: 10,
                value: sizeDraft ?? value.petSize ?? 460, disabled: !writable, style: selectStyle,
                onChange: (event) => setSizeDraft(event.target.value),
                onBlur: () => {
                  const raw = Number(sizeDraft ?? value.petSize ?? 460)
                  const rounded = Math.min(1000, Math.max(100, Math.round(raw / 10) * 10))
                  setSizeDraft(null)
                  void write('petSize', rounded)
                },
              }),
            ),
            h(Field, { label: '移动频繁度（%）', hint: '数值越高，待机时越容易走动。' },
              h('input', {
                type: 'range', min: 0, max: 100, step: 1,
                value: value.moveChance ?? 20, disabled: status !== 'ready',
                onChange: (event) => void writeSlider('moveChance', Number(event.target.value)),
              }),
            ),
            h(Field, { label: '空闲动作间隔（ms）', hint: '空闲动作播完后的停顿时间，0 表示立即切换。' },
              h('input', {
                type: 'range', min: 0, max: 5000, step: 100,
                value: value.actionDelayMs ?? 0, disabled: status !== 'ready',
                onChange: (event) => void writeSlider('actionDelayMs', Number(event.target.value)),
              }),
            ),
            h(Field, { label: '播放速度', hint: `${Math.round((value.playbackRate ?? 1) * 10) / 10}x，1.0～2.0。` },
              h('input', {
                type: 'range', min: 1, max: 2, step: 0.1,
                value: value.playbackRate ?? 1, disabled: status !== 'ready',
                onChange: (event) => void writeSlider('playbackRate', Number(event.target.value)),
              }),
            ),
            h(Field, { label: '活跃程度', hint: '控制空闲时微动作的出现频率。' },
              h('select', {
                value: value.activityLevel ?? 'normal', disabled: !writable, style: selectStyle,
                onChange: (event) => void write('activityLevel', event.target.value),
              },
              h('option', { value: 'quiet' }, '安静'),
              h('option', { value: 'normal' }, '标准'),
              h('option', { value: 'lively' }, '活泼')),
            ),
            h(Field, { label: '减少动态效果', hint: '减少走动、循环帧和程序化晃动。' },
              h('input', {
                type: 'checkbox', checked: value.reducedMotion === true, disabled: !writable,
                onChange: (event) => void write('reducedMotion', event.target.checked),
              }),
            ),
            h(Field, { label: '情绪衰减速度', hint: '空闲/等待时心情与精力的自然衰减速度；点击、喂食、番茄钟等奖励不受影响。' },
              h('select', {
                value: value.emotionPace ?? 'slow', disabled: !writable, style: selectStyle,
                onChange: (event) => void write('emotionPace', event.target.value),
              },
              h('option', { value: 'slow' }, '缓慢（推荐）'),
              h('option', { value: 'normal' }, '标准'),
              h('option', { value: 'fast' }, '快速')),
            ),
            h(Field, { label: '气泡显示', hint: '常驻显示、完全隐藏，或自定义哪些状态显示气泡。' },
              h('select', {
                value: value.bubbleMode ?? 'always', disabled: !writable, style: selectStyle,
                onChange: (event) => void write('bubbleMode', event.target.value),
              },
              h('option', { value: 'always' }, '常驻显示'),
              h('option', { value: 'hidden' }, '完全隐藏'),
              h('option', { value: 'custom' }, '自定义显示状态')),
            ),
            (value.bubbleMode ?? 'always') !== 'hidden'
              ? h(Field, { label: '气泡大小', hint: `${Math.round((value.bubbleScale ?? 1) * 100)}%` },
                  h('input', {
                    type: 'range', min: 0.8, max: 1.2, step: 0.05, value: value.bubbleScale ?? 1,
                    disabled: status !== 'ready',
                    onChange: (event) => void writeSlider('bubbleScale', Number(event.target.value)),
                  }),
                )
              : null,
            (value.bubbleMode ?? 'always') === 'custom'
              ? h(Field, { label: '自定义显示状态', hint: '勾选后，只有这些状态出现时才会显示气泡。' },
                  h(BubbleStatePicker, {
                    value: value.bubbleStates ?? ['SUCCESS', 'ERROR', 'WAITING'],
                    disabled: !writable,
                    onChange: (next) => void write('bubbleStates', next),
                  }),
                )
              : null,
            h(Field, { label: '响应子 Agent', hint: '默认只跟随顶层任务，避免状态过度跳动。' },
              h('input', {
                type: 'checkbox', checked: value.includeSubagents === true, disabled: !writable,
                onChange: (event) => void write('includeSubagents', event.target.checked),
              }),
            ),
            h(Field, { label: '闲聊会话 ID', hint: '粘贴已有的 DSH 会话 ID，文字和语音闲聊会发到这里。留空使用独立闲聊。' },
              h('input', {
                type: 'text', disabled: !writable, style: selectStyle,
                ...textField('chatSessionId', (id) => id || '', (text) => text.trim()),
              }),
            ),
            h(Field, { label: '节日祝福', hint: '识别阳历与农历节日，在桌宠里显示祝福入口并在首次启动时自动播放。' },
              h('input', {
                type: 'checkbox', checked: value.holidayEnabled === true, disabled: !writable,
                onChange: (event) => void write('holidayEnabled', event.target.checked),
              }),
            ),
            h(Field, {
              label: '今日节日',
              hint: todayFestival ? `今天是${todayFestival.label}，可手动播放祝福。` : '今天没有匹配到已配置节日。',
            },
              todayFestival
                ? h('button', {
                    type: 'button',
                    style: Object.assign({}, festivalButtonStyle, {
                      opacity: value.holidayEnabled === true && writable ? 1 : 0.55,
                      cursor: value.holidayEnabled === true && writable ? 'pointer' : 'not-allowed',
                    }),
                    disabled: value.holidayEnabled !== true || !writable,
                    onClick: () => void playFestival(),
                  }, value.holidayEnabled === true ? `播放${todayFestival.label}祝福` : '先开启节日祝福')
                : h('span', { style: { opacity: 0.72 } }, '今日无节日'),
            ),
            festivalStatus ? h('small', { role: 'status' }, festivalStatus) : null,
            h(Field, { label: '启用语音功能', hint: '关闭后隐藏所有麦克风/语音唤醒入口，保护隐私。' },
              h('input', {
                type: 'checkbox', checked: value.voiceEnabled !== false, disabled: !writable,
                onChange: (event) => void write('voiceEnabled', event.target.checked),
              }),
            ),
            h(Field, { label: '启动时语音唤醒', hint: '开启后桌宠启动会自动打开麦克风听“大肥鱼+指令”。' },
              h('input', {
                type: 'checkbox', checked: value.voiceWakeAutoStart === true, disabled: !writable,
                onChange: (event) => void write('voiceWakeAutoStart', event.target.checked),
              }),
            ),
            h(Field, { label: '允许行走', hint: '关闭后待机不会再走动。' },
              h('input', {
                type: 'checkbox', checked: value.walkEnabled !== false, disabled: !writable,
                onChange: (event) => void write('walkEnabled', event.target.checked),
              }),
            ),
            h(Field, { label: '默认天气城市', hint: '语音查天气的默认城市；留空=自动定位（按公网 IP 推断）。' },
              h('input', {
                type: 'text', disabled: !writable, style: selectStyle,
                placeholder: '如：北京',
                ...textField('weatherCity', (city) => city || '', (text) => text.trim()),
              }),
            ),
            h(Field, { label: '自定义待机动作', hint: '填写动作名，用逗号分隔；留空=全部动作。' },
              h('textarea', {
                rows: 3,
                style: Object.assign({ width: '100%', padding: '6px 8px', borderRadius: 8 }, selectStyle),
                disabled: !writable,
                ...listField('enabledActions'),
              }),
            ),
            h(Field, { label: '自定义播放顺序', hint: '按顺序播放这些动作，用逗号分隔；留空=随机。' },
              h('textarea', {
                rows: 3,
                style: Object.assign({ width: '100%', padding: '6px 8px', borderRadius: 8 }, selectStyle),
                disabled: !writable,
                ...listField('actionOrder'),
              }),
            ),
            h(Field, { label: '番茄钟工作时长（分钟）', hint: '右键菜单“开始番茄钟”使用此时长。' },
              h('input', {
                type: 'number', min: 1, max: 120, step: 1,
                value: value.workMinutes ?? 25, disabled: !writable, style: selectStyle,
                onChange: (event) => void write('workMinutes', Number(event.target.value)),
              }),
            ),
            h(Field, { label: '番茄钟休息时长（分钟）', hint: '右键菜单“开始短休息”使用此时长。' },
              h('input', {
                type: 'number', min: 1, max: 60, step: 1,
                value: value.breakMinutes ?? 5, disabled: !writable, style: selectStyle,
                onChange: (event) => void write('breakMinutes', Number(event.target.value)),
              }),
            ),
            busy ? h('small', { role: 'status' }, '正在保存…') : null,
          ),
      )
    }

    function apply(ctx) {
      ctx.inject?.(['uiWorkspace'], (workspaceCtx) => {
        const openSession = (id) => {
          if (typeof id !== 'string' || !id) return
          workspaceCtx.uiWorkspace.openSession(id)
          window.focus()
        }
        const openLinkedSession = () => {
          const fragment = new URLSearchParams(window.location.hash.slice(1))
          const id = fragment.get('pet-session')
          if (!id) return
          openSession(id)
          window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search)
        }
        workspaceCtx.effect(() => {
          openLinkedSession()
          window.addEventListener('hashchange', openLinkedSession)
          const events = new EventSource('/plugins/better-dsh-pet/navigation')
          events.onmessage = ({ data }) => openSession(JSON.parse(data))
          return () => {
            window.removeEventListener('hashchange', openLinkedSession)
            events.close()
          }
        })
      })
      ctx.slots.inject('settings.section', () => ctx.slots.register({
        name: 'settings.section', id: 'better-dsh-pet', order: 30, label: '大肥鱼桌宠',
        inject: () => ({}),
      }, PetSettingsCard))
      ctx.slots.inject('settings.plugin.item', () => {
        const kind = typeof ctx.slots.spec === 'function'
          ? ctx.slots.spec('settings.plugin.item')?.kind
          : undefined
        // 不同 DSH 客户端版本对 settings.plugin.item 的槽位类型不同：
        // 旧版是 list（用 id 标识卡片），新版可能是 keyed（用 key 标识）。
        // 这里同时带上 id 和 key，两种声明都能兼容。
        const options = {
          name: 'settings.plugin.item',
          id: 'better-dsh-pet',
          key: 'better-dsh-pet',
          order: 30,
          inject: () => ({}),
        }
        // 若运行时的槽位规格明确是 keyed，则只保留 key（避免多余字段带来歧义）；
        // 其余情况（list / 未知）保留 id，保证旧版 DSH 也能正常加载。
        if (kind === 'keyed') delete options.id
        return ctx.slots.register(options, PetSettingsCard)
      })
    }

    exports.name = 'better-dsh-pet-client'
    exports.inject = ['slots']
    exports.apply = apply
    return module.exports
  },
})
