import { useEffect, useId, useState } from 'react'
import { checkValue } from '../catalog.js'

function NumberField({ param, value, disabled, onChange, id }) {
  const [text, setText] = useState(String(value))
  const [error, setError] = useState(null)
  useEffect(() => { setText(String(value)); setError(null) }, [value])

  const commit = (raw) => {
    setText(raw)
    const parsed = raw.trim() === '' ? NaN : Number(raw)
    const problem = checkValue(param, parsed)
    setError(problem)
    if (!problem && parsed !== value) onChange(parsed)
  }
  // A model of your own may give a number no range; it then gets the box only.
  const ranged = Number.isFinite(param.min) && Number.isFinite(param.max) && param.max > param.min
  const span = param.max - param.min
  const pct = ranged ? ((value - param.min) / span) * 100 : 0
  return (
    <>
      <div className={`number-row${ranged ? '' : ' is-free'}`}>
        {ranged && (
          <input className="slider" type="range" min={param.min} max={param.max} step={param.step ?? 'any'} value={value}
            disabled={disabled} aria-label={`${param.label} slider`} style={{ '--pct': `${pct}%` }}
            onChange={(e) => commit(e.target.value)} />
        )}
        <div className={`number-box${error ? ' has-error' : ''}`}>
          <input id={id} type="number" inputMode="decimal" min={param.min} max={param.max} step={param.step ?? 'any'}
            value={text} disabled={disabled} aria-invalid={Boolean(error)}
            onChange={(e) => commit(e.target.value)} onBlur={() => { if (error) { setText(String(value)); setError(null) } }} />
          {param.unit && <span className="unit">{param.unit}</span>}
        </div>
      </div>
      {error && <p className="field-error" role="alert">{error}</p>}
    </>
  )
}

function TextField({ param, value, disabled, onChange, id }) {
  const problem = checkValue(param, value)
  const count = typeof value === 'string' ? Array.from(value).length : 0
  return (
    <>
      <textarea id={id} className="text-input" rows={param.rows || 2} maxLength={param.max_length}
        placeholder={param.placeholder} value={value} disabled={disabled} aria-invalid={Boolean(problem)}
        spellCheck="false"
        onChange={(e) => onChange(e.target.value)} />
      {problem && <p className="field-error" role="alert">{problem}</p>}
      {param.max_length && <p className="field-count">{count}/{param.max_length}</p>}
    </>
  )
}

const AXES = ['X', 'Y', 'Z', 'W']

// A vector from a model of your own: one number box per element.
function VectorField({ param, value, disabled, onChange, id }) {
  const values = Array.isArray(value) ? value : param.default
  const [texts, setTexts] = useState(() => values.map(String))
  const [error, setError] = useState(null)
  useEffect(() => { setTexts(values.map(String)); setError(null) }, [JSON.stringify(values)])
  const element = { ...param, type: param.element || 'number', options: undefined }
  const commit = (index, raw) => {
    const nextTexts = texts.map((text, i) => (i === index ? raw : text))
    setTexts(nextTexts)
    const parsed = raw.trim() === '' ? NaN : Number(raw)
    const problem = checkValue(element, parsed)
    setError(problem)
    if (!problem && parsed !== values[index]) onChange(values.map((item, i) => (i === index ? parsed : item)))
  }
  return (
    <>
      <div className="vector-row" id={id}>
        {texts.map((text, index) => (
          <div key={index} className={`number-box${error ? ' has-error' : ''}`}>
            <span className="unit vector-axis">{AXES[index]}</span>
            <input type="number" inputMode="decimal" min={param.min} max={param.max} step={param.step ?? 'any'}
              value={text} disabled={disabled} aria-label={`${param.label} ${AXES[index]}`}
              onChange={(e) => commit(index, e.target.value)}
              onBlur={() => { if (error) { setTexts(values.map(String)); setError(null) } }} />
          </div>
        ))}
      </div>
      {error && <p className="field-error" role="alert">{error}</p>}
    </>
  )
}

export function ParamField({ param, value, disabled, disabledHint, serverError, onChange }) {
  const id = useId()
  const hint = disabled ? disabledHint : param.help
  if (param.type === 'boolean') {
    return (
      <div className={`field field-switch${disabled ? ' is-disabled' : ''}${serverError ? ' is-invalid' : ''}`}>
        <div className="field-text">
          <label htmlFor={id}>{param.label}</label>
          {hint && <p className="field-help">{hint}</p>}
          {serverError && <p className="field-error" role="alert">{serverError}</p>}
        </div>
        <button id={id} type="button" role="switch" aria-checked={value} className="switch" disabled={disabled}
          onClick={() => onChange(!value)}><span /></button>
      </div>
    )
  }
  const options = param.options
  const segmented = options && options.length <= 3 && options.every((o) => o.label.length <= 12)
  return (
    <div className={`field${disabled ? ' is-disabled' : ''}${serverError ? ' is-invalid' : ''}`}>
      <div className="field-head">
        <label htmlFor={id}>{param.label}</label>
        {hint && <span className="field-hint" tabIndex={0} data-tip={hint} aria-label={hint}>?</span>}
      </div>
      {segmented ? (
        <div className="segmented segmented-sm" role="radiogroup" aria-label={param.label} id={id}>
          {options.map((o) => (
            <button key={o.value} type="button" role="radio" aria-checked={value === o.value} disabled={disabled}
              className={value === o.value ? 'is-active' : ''} onClick={() => onChange(o.value)}>{o.label}</button>
          ))}
        </div>
      ) : options ? (
        <div className="select-wrap">
          <select id={id} value={options.findIndex((o) => o.value === value)} disabled={disabled}
            onChange={(e) => onChange(options[Number(e.target.value)]?.value ?? value)}>
            {options.map((o, index) => <option key={String(o.value)} value={index}>{o.label}</option>)}
          </select>
        </div>
      ) : param.type === 'vector' ? (
        <VectorField id={id} param={param} value={value} disabled={disabled} onChange={onChange} />
      ) : param.type === 'text' ? (
        <TextField id={id} param={param} value={value} disabled={disabled} onChange={onChange} />
      ) : (
        <NumberField id={id} param={param} value={value} disabled={disabled} onChange={onChange} />
      )}
      {serverError && <p className="field-error" role="alert">{serverError}</p>}
    </div>
  )
}
