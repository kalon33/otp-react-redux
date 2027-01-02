import { connect } from 'react-redux'
import { FormattedMessage, useIntl } from 'react-intl'
import React, { useCallback, useEffect, useState } from 'react'
import styled from 'styled-components'

import * as apiActions from '../../actions/api'
import * as formActions from '../../actions/form'
import {
  cancelTripReminderPushes,
  syncTripReminderPushes
} from '../../util/push-relay'
import {
  DEFAULT_REMINDER_LEAD,
  REMINDER_CHOICES_MINUTES
} from '../../util/trip-reminder'
import {
  deletePlannedTrip,
  getHistoryRetentionDays,
  loadLastPlannedSearch,
  loadPlannedTripHistory,
  loadPlannedTrips,
  PlannedTrip,
  PlannedTripQuery,
  RETENTION_CHOICES_DAYS,
  savePlannedTrip,
  setHistoryRetentionDays,
  setTripReminderLeads
} from '../../util/planned-trips'

import {
  HelperText,
  PanelPrimaryButton,
  PanelSecondaryButton,
  PanelTextInput
} from './styled'
import { summarizeQuery } from './user-settings-i18n'

/**
 * Planned trips (cycle 30): save the trip the rider just planned under a
 * name, bring it back with one tap to re-plan it exactly as saved, and see
 * the history of the last week's plannings (retention configurable).
 *
 * All lists live in localStorage (util/planned-trips); this panel is their
 * only UI, so component state is enough — there is no reducer to notify.
 */

const Section = styled.section`
  margin: 8px 0;
`

const SectionLabel = styled.div`
  color: #555;
  font-size: 13px;
  font-weight: 600;
  margin: 8px 0 2px;
`

const Note = styled(HelperText)`
  margin: 4px 0;
`

const InlineRow = styled.div`
  align-items: center;
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin: 8px 0;

  input {
    flex: 1 1 160px;
    min-height: 44px;
    min-width: 0;
  }
`

const InlinePrimary = styled(PanelPrimaryButton)`
  margin-top: 0;
  min-height: 44px;
  min-width: 44px;
`

const List = styled.ul`
  list-style: none;
  margin: 8px 0 0;
  padding: 0;
`

const Item = styled.li`
  border-top: 1px solid #eee;
  padding: 8px 0;
`

const ItemName = styled.button`
  background: none;
  border: none;
  color: inherit;
  font-weight: 600;
  padding: 0;
  text-align: left;
`

const ItemDetail = styled.div`
  color: #555;
  font-size: 13px;
  overflow-wrap: anywhere;
`

const ItemActions = styled.div`
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 6px;
`

const DangerButton = styled(PanelSecondaryButton)<{ confirming?: boolean }>`
  border-color: ${(p) => (p.confirming ? '#d32f2f' : '#ccc')};
  color: ${(p) => (p.confirming ? '#d32f2f' : '#333')};
`

const RetentionSelect = styled.select`
  min-height: 34px;
`

const ReminderToggle = styled.label`
  align-items: center;
  color: #555;
  display: flex;
  font-size: 13px;
  gap: 6px;
`

const ReminderChip = styled.span`
  background: #e8f0fe;
  border-radius: 9px;
  color: #1a73e8;
  font-size: 12px;
  font-weight: 600;
  margin-right: 4px;
  padding: 1px 6px;
`

const ReminderChipButton = styled.button<{ selected?: boolean }>`
  background: ${(p) => (p.selected ? '#1a73e8' : '#eee')};
  border: none;
  border-radius: 9px;
  color: ${(p) => (p.selected ? '#fff' : '#555')};
  font-size: 12px;
  font-weight: 600;
  margin: 2px 4px 2px 0;
  min-height: 30px;
  padding: 2px 10px;
`

/** The collapsed one-line header: the panel must never again push the
 * results below the fold — everything but this row hides until asked. */
const HeaderButton = styled.button`
  align-items: center;
  background: none;
  border: none;
  color: #555;
  display: flex;
  font-size: 13px;
  font-weight: 600;
  gap: 6px;
  margin: 8px 0 2px;
  padding: 4px 0;
  text-align: left;
  width: 100%;
`

const Caret = styled.span<{ open?: boolean }>`
  display: inline-block;
  transform: rotate(${(p) => (p.open ? 90 : 0)}deg);
  transition: transform 150ms ease;
`

const CountChip = styled.span`
  background: #eee;
  border-radius: 9px;
  color: #555;
  font-weight: 600;
  padding: 0 6px;
`

/**
 * The leads picker: one toggle chip per offered lead, at most three on. A
 * rider asking for "2 h, 1 h et 10 min avant" taps all three; untapped
 * chips are off.
 */
/**
 * The relay-backed body of one reminder: the same wording the in-tab
 * scheduler shows, so a pushed notification and a tab notification of the
 * same lead read identically.
 */
function reminderPushBody(
  intl: ReturnType<typeof useIntl>,
  name: string,
  lead: number,
  sendAtMs: number
): string {
  return intl.formatMessage(
    { id: 'components.PlannedTrips.reminderBody' },
    { minutes: lead, name, time: new Date(sendAtMs) }
  )
}

function ReminderLeadsPicker({
  intl,
  leads,
  onChange
}: {
  intl: ReturnType<typeof useIntl>
  leads: number[]
  onChange: (leads: number[]) => void
}): JSX.Element {
  return (
    <span
      aria-label={intl.formatMessage({
        id: 'components.PlannedTrips.reminderMinutesLabel'
      })}
      className="planned-trip-reminder-leads"
      role="group"
    >
      {REMINDER_CHOICES_MINUTES.map((minutes) => {
        const selected = leads.includes(minutes)
        return (
          <ReminderChipButton
            aria-pressed={selected}
            className="planned-trip-reminder-lead"
            key={minutes}
            onClick={() =>
              onChange(
                selected
                  ? leads.filter((l) => l !== minutes)
                  : [...leads, minutes]
              )
            }
            selected={selected}
            type="button"
          >
            {reminderChoiceLabel(minutes, intl)}
          </ReminderChipButton>
        )
      })}
    </span>
  )
}

function reminderChoiceLabel(
  minutes: number,
  intl: ReturnType<typeof useIntl>
): string {
  if (minutes >= 60 && minutes % 60 === 0) {
    return intl.formatMessage(
      { id: 'components.PlannedTrips.reminderChoiceHours' },
      { hours: minutes / 60 }
    )
  }
  return intl.formatMessage(
    { id: 'components.PlannedTrips.reminderChoice' },
    { minutes }
  )
}

function ReminderOption({
  intl,
  minutes
}: {
  intl: ReturnType<typeof useIntl>
  minutes: number
}): JSX.Element {
  return <option value={minutes}>{reminderChoiceLabel(minutes, intl)}</option>
}

function querySummary(
  query: PlannedTripQuery,
  intl: ReturnType<typeof useIntl>
): string {
  try {
    return summarizeQuery(query, intl).trim()
  } catch {
    return ''
  }
}

/** "Save this trip…" → name field → Save (→ "Replace Home?"). */
function SavePlannedTripForm({
  onSaved
}: {
  onSaved: () => void
}): JSX.Element {
  const intl = useIntl()
  const [editing, setEditing] = useState(false)
  const [name, setName] = useState('')
  const [replaceName, setReplaceName] = useState<string | null>(null)
  const [message, setMessage] = useState<JSX.Element | null>(null)
  const [remind, setRemind] = useState(false)
  const [reminderLeads, setReminderLeads] = useState<number[]>([
    DEFAULT_REMINDER_LEAD
  ])

  const reset = useCallback(() => {
    setEditing(false)
    setReplaceName(null)
    setName('')
    setRemind(false)
    setReminderLeads([DEFAULT_REMINDER_LEAD])
  }, [])

  // The reminder needs the browser's notification permission: ask when the
  // rider asks for a reminder (save form), not on page load — an unexplained
  // popup at launch is refused on sight. A refusal is not fatal: the trip is
  // still saved, and the scheduler stays silent until the permission is
  // granted (the toggle can be re-tapped, which re-asks).
  const requestReminderPermission = useCallback(async () => {
    if (typeof Notification === 'undefined') return
    if (Notification.permission === 'denied') return
    if (Notification.permission !== 'granted') {
      try {
        await Notification.requestPermission()
      } catch {
        // Safari's callback form, or a dismissed prompt: the scheduler
        // checks the permission again before every firing anyway.
      }
    }
  }, [])

  const save = useCallback(
    (replace: boolean) => {
      const leads = remind ? reminderLeads : []
      if (leads.length > 0) requestReminderPermission()
      const result = savePlannedTrip(
        name,
        loadLastPlannedSearch(),
        replace,
        leads
      )
      if (result.ok) {
        // The relay books the same reminders for the webapp-closed case;
        // failures are silent by design (push is an enhancement, the trip
        // is saved, the in-tab scheduler still covers the open case).
        syncTripReminderPushes(result.trip, (lead, sendAtMs) =>
          reminderPushBody(intl, result.trip.name, lead, sendAtMs)
        ).catch(() => undefined)
        reset()
        onSaved()
        setMessage(
          <FormattedMessage
            id="components.PlannedTrips.savedAs"
            values={{ name: result.trip.name }}
          />
        )
        return
      }
      if (result.error === 'exists' && result.existing) {
        setReplaceName(result.existing.name)
        return
      }
      if (result.error === 'noQuery') {
        reset()
        setMessage(
          <FormattedMessage id="components.PlannedTrips.nothingToSave" />
        )
      }
    },
    [name, onSaved, remind, reminderLeads, requestReminderPermission, reset]
  )

  if (!editing) {
    return (
      <>
        <PanelSecondaryButton
          className="planned-trip-save-open"
          onClick={() => {
            setMessage(null)
            setEditing(true)
          }}
          type="button"
        >
          <FormattedMessage id="components.PlannedTrips.saveOpen" />
        </PanelSecondaryButton>
        {message && <Note className="planned-trip-save-note">{message}</Note>}
      </>
    )
  }

  if (replaceName) {
    return (
      <InlineRow className="planned-trip-replace">
        <span>
          <FormattedMessage
            id="components.PlannedTrips.replaceAsk"
            values={{ name: replaceName }}
          />
        </span>
        <InlinePrimary
          className="planned-trip-replace-yes"
          onClick={() => save(true)}
          type="button"
        >
          <FormattedMessage id="components.PlannedTrips.replace" />
        </InlinePrimary>
        <PanelSecondaryButton
          className="planned-trip-replace-no"
          onClick={() => setReplaceName(null)}
          type="button"
        >
          <FormattedMessage id="common.forms.cancel" />
        </PanelSecondaryButton>
      </InlineRow>
    )
  }

  return (
    <form
      className="planned-trip-save-form"
      onSubmit={(e) => {
        e.preventDefault()
        if (name.trim()) save(false)
      }}
    >
      <InlineRow>
        <PanelTextInput
          aria-label={intl.formatMessage({
            id: 'components.PlannedTrips.nameLabel'
          })}
          className="planned-trip-name"
          enterKeyHint="done"
          maxLength={40}
          onChange={(e) => setName(e.target.value)}
          placeholder={intl.formatMessage({
            id: 'components.PlannedTrips.namePlaceholder'
          })}
          type="text"
          value={name}
        />
        <InlinePrimary
          className="planned-trip-save"
          disabled={!name.trim()}
          type="submit"
        >
          <FormattedMessage id="components.PlannedTrips.save" />
        </InlinePrimary>
        <PanelSecondaryButton onClick={reset} type="button">
          <FormattedMessage id="common.forms.cancel" />
        </PanelSecondaryButton>
      </InlineRow>
      <InlineRow className="planned-trip-reminder-row">
        <ReminderToggle>
          <input
            checked={remind}
            onChange={(e) => setRemind(e.target.checked)}
            type="checkbox"
          />
          <FormattedMessage id="components.PlannedTrips.reminderLabel" />
        </ReminderToggle>
        {remind && (
          <ReminderLeadsPicker
            intl={intl}
            leads={reminderLeads}
            onChange={setReminderLeads}
          />
        )}
      </InlineRow>
      {remind && (
        <Note className="planned-trip-reminder-note">
          <FormattedMessage id="components.PlannedTrips.reminderNote" />
        </Note>
      )}
    </form>
  )
}

/** One saved trip: Use (re-plan as saved) / Delete (a second tap confirms). */
function PlannedTripRow({
  onDeleteDone,
  onResume,
  trip
}: {
  onDeleteDone: () => void
  onResume: (query: PlannedTripQuery) => void
  trip: PlannedTrip
}): JSX.Element {
  const intl = useIntl()
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [editReminder, setEditReminder] = useState(false)

  // "Tap again to delete" lapses on its own: a stray tap minutes later must
  // not delete anything.
  useEffect(() => {
    if (!confirmDelete) return
    const timer = setTimeout(() => setConfirmDelete(false), 4000)
    return () => clearTimeout(timer)
  }, [confirmDelete])

  return (
    <Item className="planned-trip-item">
      <ItemName
        className="planned-trip-use"
        onClick={() => onResume(trip.query)}
        type="button"
      >
        {trip.name}
      </ItemName>
      <ItemDetail className="planned-trip-item-detail">
        {querySummary(trip.query, intl)}
        {trip.reminderLeads.map((lead) => (
          <ReminderChip className="planned-trip-reminder-chip" key={lead}>
            <FormattedMessage
              id="components.PlannedTrips.reminderChip"
              values={{ minutes: lead }}
            />
          </ReminderChip>
        ))}
      </ItemDetail>
      <ItemActions>
        <PanelSecondaryButton
          className="planned-trip-use-button"
          onClick={() => onResume(trip.query)}
          type="button"
        >
          <FormattedMessage id="components.PlannedTrips.use" />
        </PanelSecondaryButton>
        <PanelSecondaryButton
          className="planned-trip-reminder-edit"
          onClick={() => setEditReminder((v) => !v)}
          type="button"
        >
          {trip.reminderLeads.length > 0 ? (
            <FormattedMessage id="components.PlannedTrips.reminderChange" />
          ) : (
            <FormattedMessage id="components.PlannedTrips.reminderAdd" />
          )}
        </PanelSecondaryButton>
        <DangerButton
          className="planned-trip-delete"
          confirming={confirmDelete}
          onClick={() => {
            if (confirmDelete) {
              cancelTripReminderPushes(trip.id).catch(() => undefined)
              deletePlannedTrip(trip.id)
              onDeleteDone()
            } else {
              setConfirmDelete(true)
            }
          }}
          type="button"
        >
          {confirmDelete ? (
            <FormattedMessage id="components.PlannedTrips.deleteConfirm" />
          ) : (
            <FormattedMessage id="components.PlannedTrips.delete" />
          )}
        </DangerButton>
        {editReminder && (
          <InlineRow className="planned-trip-reminder-edit-row">
            <ReminderLeadsPicker
              intl={intl}
              leads={trip.reminderLeads}
              onChange={(leads) => {
                const next = setTripReminderLeads(trip.id, leads)
                const updated = next.find((t) => t.id === trip.id)
                if (updated) {
                  syncTripReminderPushes(updated, (lead, sendAtMs) =>
                    reminderPushBody(intl, updated.name, lead, sendAtMs)
                  ).catch(() => undefined)
                }
              }}
            />
            <PanelSecondaryButton
              className="planned-trip-reminder-done"
              onClick={() => setEditReminder(false)}
              type="button"
            >
              <FormattedMessage id="components.PlannedTrips.reminderDone" />
            </PanelSecondaryButton>
            {trip.reminderLeads.length > 0 && (
              <PanelSecondaryButton
                className="planned-trip-reminder-clear"
                onClick={() => setTripReminderLeads(trip.id, [])}
                type="button"
              >
                <FormattedMessage id="components.PlannedTrips.reminderOff" />
              </PanelSecondaryButton>
            )}
          </InlineRow>
        )}
      </ItemActions>
    </Item>
  )
}

/** The one-line toggle: collapsed it is all the panel ever shows. */
function PanelHeader({
  historyCount,
  onToggle,
  open,
  tripsCount
}: {
  historyCount: number
  onToggle: () => void
  open: boolean
  tripsCount: number
}): JSX.Element {
  return (
    <HeaderButton
      aria-expanded={open}
      className="planned-trips-toggle"
      onClick={onToggle}
      type="button"
    >
      <Caret open={open}>▸</Caret>
      <FormattedMessage id="components.PlannedTrips.header" />
      {tripsCount > 0 && (
        <CountChip>
          <FormattedMessage
            id="components.PlannedTrips.savedCount"
            values={{ count: tripsCount }}
          />
        </CountChip>
      )}
      {historyCount > 0 && (
        <CountChip>
          <FormattedMessage
            id="components.PlannedTrips.historyCount"
            values={{ count: historyCount }}
          />
        </CountChip>
      )}
    </HeaderButton>
  )
}

/**
 * The planned-trips panel: save the last planned trip under a name, the
 * saved trips, and the history of the last `retention days` (configurable).
 * Every list is re-read from storage on render; deletes and retention
 * changes bump a counter to trigger that re-read.
 */
function PlannedTripsPanel({
  routingQuery,
  setQueryParam,
  setUrlSearch
}: {
  routingQuery: () => void
  setQueryParam: (params: Record<string, unknown>) => void
  setUrlSearch: (params: Record<string, unknown>) => void
}): JSX.Element {
  const intl = useIntl()
  // Collapsed by default: the form screen is tight, and the results list
  // must stay reachable (rider report: the expanded panel pushed it below
  // the fold, and the desktop panel does not scroll).
  const [open, setOpen] = useState(false)
  const [showAllHistory, setShowAllHistory] = useState(false)
  const [reloadKey, setReloadKey] = useState(0)
  const [retentionDays, setRetentionDays] = useState(() =>
    getHistoryRetentionDays()
  )
  const reload = useCallback(() => setReloadKey((k) => k + 1), [])
  // The lists are re-read from storage on every render (they are small; the
  // writes happen in util functions, not in any reducer) so a save, a delete
  // or a retention change is picked up on the next render.
  const trips = loadPlannedTrips()
  const history = loadPlannedTripHistory()
  const shownHistory = showAllHistory ? history : history.slice(0, 3)

  const onResume = useCallback(
    (query: PlannedTripQuery) => {
      // Restore the planning exactly as saved (places, date/time, modes,
      // preferences), then re-plan. modeButtons/modeSettings ride the URL
      // like the recent-searches restore path; `modes` is derived by
      // routingQuery from them, so it is not spread into the query params.
      const { modeButtons, modeSettings, modes, ...rest } = query as {
        [key: string]: unknown
        modeButtons?: string
        modeSettings?: unknown
        modes?: unknown
      }
      setQueryParam(rest)
      if (modeButtons) setUrlSearch({ modeButtons })
      if (modeSettings) setUrlSearch({ modeSettings })
      routingQuery()
      reload()
    },
    [reload, routingQuery, setQueryParam, setUrlSearch]
  )

  if (!open) {
    return (
      <Section
        className="planned-trips planned-trips-collapsed"
        key={reloadKey}
      >
        <PanelHeader
          historyCount={history.length}
          onToggle={() => setOpen(true)}
          open={false}
          tripsCount={trips.length}
        />
      </Section>
    )
  }

  return (
    <Section className="planned-trips" key={reloadKey}>
      <PanelHeader
        historyCount={history.length}
        onToggle={() => setOpen(false)}
        open
        tripsCount={trips.length}
      />
      <SavePlannedTripForm onSaved={reload} />
      {trips.length > 0 && (
        <List className="planned-trip-list">
          {trips.map((trip) => (
            <PlannedTripRow
              key={trip.id}
              onDeleteDone={reload}
              onResume={onResume}
              trip={trip}
            />
          ))}
        </List>
      )}
      <SectionLabel>
        <FormattedMessage
          id="components.PlannedTrips.historyHeader"
          values={{ days: retentionDays }}
        />
      </SectionLabel>
      <InlineRow className="planned-trip-retention">
        <label htmlFor="planned-trip-retention-days">
          <FormattedMessage id="components.PlannedTrips.retentionLabel" />
        </label>
        <RetentionSelect
          id="planned-trip-retention-days"
          onChange={(e) => {
            const days = Number(e.target.value)
            setRetentionDays(days)
            setHistoryRetentionDays(days)
            reload()
          }}
          value={retentionDays}
        >
          {RETENTION_CHOICES_DAYS.map((days) => (
            <option key={days} value={days}>
              {intl.formatMessage(
                { id: 'components.PlannedTrips.retentionChoice' },
                { days }
              )}
            </option>
          ))}
        </RetentionSelect>
      </InlineRow>
      {history.length === 0 ? (
        <Note className="planned-trip-history-empty">
          <FormattedMessage id="components.PlannedTrips.historyEmpty" />
        </Note>
      ) : (
        <>
          <List className="planned-trip-history">
            {shownHistory.map((entry) => (
              <Item className="planned-trip-history-item" key={entry.id}>
                <ItemName
                  className="planned-trip-history-use"
                  onClick={() => onResume(entry.query)}
                  type="button"
                >
                  {querySummary(entry.query, intl)}
                </ItemName>
                <ItemDetail>
                  {intl.formatDate(entry.timestamp, {
                    dateStyle: 'medium',
                    timeStyle: 'short'
                  })}
                </ItemDetail>
              </Item>
            ))}
          </List>
          {history.length > shownHistory.length && (
            <PanelSecondaryButton
              className="planned-trip-history-more"
              onClick={() => setShowAllHistory(true)}
              type="button"
            >
              <FormattedMessage
                id="components.PlannedTrips.historyShowAll"
                values={{ count: history.length }}
              />
            </PanelSecondaryButton>
          )}
          {showAllHistory && history.length > 3 && (
            <PanelSecondaryButton
              className="planned-trip-history-less"
              onClick={() => setShowAllHistory(false)}
              type="button"
            >
              <FormattedMessage id="components.PlannedTrips.historyShowLess" />
            </PanelSecondaryButton>
          )}
        </>
      )}
    </Section>
  )
}

// connect to the redux store
const mapDispatchToProps = {
  routingQuery: apiActions.routingQuery,
  setQueryParam: formActions.setQueryParam,
  setUrlSearch: apiActions.setUrlSearch
}

export default connect(null, mapDispatchToProps)(PlannedTripsPanel)
