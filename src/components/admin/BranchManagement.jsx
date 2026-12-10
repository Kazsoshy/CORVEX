import { createPortal } from 'react-dom';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import './BranchManagement.css';
import './BranchDetail.css';
import apiClient from '../../api/apiClient';
import { reverseGeocodeLocation } from '../../api/territoriesService';
import { Pagination } from '../shared/Pagination';
import { usePagination } from '../../hooks/usePagination';
import { EmptyState } from '../shared/EmptyState';
import { LoadingState } from '../shared/LoadingState';
import { RowActionsMenu } from '../shared/RowActionMenu';
import { StatusBadge } from '../StatusBadge';
import LeafletMap from '../common/LeafletMap';
import {
  getRegions,
  getProvincesForBranchForm,
  getCities,
  getBarangays,
  resolveBranchAddressSelection,
} from '../../utils/phAddress.js';
import { formatDisplayDate, formatDisplayDateTime, formatPhone } from '../../utils/formatters.js';

const DEFAULT_ADMIN_BASE = '/operating-manager/admin';

const EMPTY_BRANCH_FORM = {
  branch_name: '',
  address_street: '',
  address_barangay: '',
  address_city: '',
  address_province: '',
  address_region: '',
  address_zip: '',
  latitude: '',
  longitude: '',
  contact_no: '',
  email: '',
};

const DEFAULT_MAP_CENTER = [7.0731, 125.6128];

/** Empty strings must not count as coordinates (Number('') is 0). */
function hasCoordinate(value) {
  return value !== '' && value != null && Number.isFinite(Number(value));
}

function currentLocationErrorMessage(error) {
  if (error?.code === 1) return 'Location access is blocked. Allow location for this site, then try again.';
  if (error?.code === 2) return 'Your current location is unavailable. Click the map to place the pin.';
  if (error?.code === 3) return 'Finding your location took too long. Try again or click the map.';
  return 'Could not get your location. Click the map to place the pin.';
}

function BranchMapPinPicker({ latitude, longitude, onChange, onLocationTracked }) {
  const [tracking, setTracking] = useState(false);
  const [trackError, setTrackError] = useState('');
  const watchIdRef = useRef(null);
  const lastGeoKeyRef = useRef('');
  const hasPin = hasCoordinate(latitude) && hasCoordinate(longitude);
  const pinCenter = useMemo(
    () => (hasPin ? [Number(latitude), Number(longitude)] : DEFAULT_MAP_CENTER),
    [hasPin, latitude, longitude]
  );

  const stopTracking = useCallback(() => {
    if (watchIdRef.current !== null && typeof navigator !== 'undefined' && navigator.geolocation) {
      navigator.geolocation.clearWatch(watchIdRef.current);
      watchIdRef.current = null;
    }
    setTracking(false);
  }, []);

  useEffect(() => stopTracking, [stopTracking]);

  const setPin = ({ lat, lng }, fromManual = false) => {
    if (fromManual) stopTracking();
    onChange?.({
      latitude: Number(lat).toFixed(7),
      longitude: Number(lng).toFixed(7),
    });
  };

  const toggleTracking = () => {
    if (tracking) {
      stopTracking();
      return;
    }
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      setTrackError('This browser cannot access your location. Click the map to place the pin.');
      return;
    }
    setTrackError('');
    setTracking(true);
    lastGeoKeyRef.current = '';
    watchIdRef.current = navigator.geolocation.watchPosition(
      (position) => {
        const lat = position.coords.latitude;
        const lng = position.coords.longitude;
        setPin({ lat, lng });
        const geoKey = `${Number(lat).toFixed(4)},${Number(lng).toFixed(4)}`;
        if (geoKey !== lastGeoKeyRef.current) {
          lastGeoKeyRef.current = geoKey;
          onLocationTracked?.({ lat, lng });
        }
      },
      (error) => {
        stopTracking();
        setTrackError(currentLocationErrorMessage(error));
      },
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 5000 }
    );
  };

  const clearPin = () => {
    stopTracking();
    lastGeoKeyRef.current = '';
    onChange?.({ latitude: '', longitude: '' });
  };

  return (
    <div className="branch-map-picker">
      <div className="branch-map-toolbar">
        <p className="branch-map-hint">
          {tracking
            ? 'Tracking your location. Click the map or drag the marker to stop and adjust.'
            : hasPin
              ? 'Drag the marker or click the map to adjust the pin.'
              : 'Track your current location, or click the map to place the pin.'}
        </p>
        <div className="branch-map-actions">
          <button
            type="button"
            className="button secondary"
            onClick={toggleTracking}
          >
            {tracking ? 'Stop tracking' : 'Track my location'}
          </button>
          {hasPin ? (
            <button
              type="button"
              className="button secondary"
              onClick={clearPin}
            >
              Clear pin
            </button>
          ) : null}
        </div>
      </div>
      {trackError ? <p className="form-error">{trackError}</p> : null}
      <LeafletMap
        center={pinCenter}
        zoom={hasPin ? 15 : 11}
        height={300}
        showFullscreen
        onMapClick={(coords) => setPin(coords, true)}
        markers={hasPin ? [{
          id: 'branch-pin',
          position: pinCenter,
          draggable: true,
          onDragEnd: (coords) => setPin(coords, true),
          color: 'var(--text)',
          popup: 'Branch location',
        }] : []}
      />
    </div>
  );
}

function BranchAddressForm({ form, setForm, errors }) {
  const [geoCodes, setGeoCodes] = useState({ regCode: '', provCode: '', munCityCode: '' });
  const [barangayOptions, setBarangayOptions] = useState([]);
  const [barangaysLoading, setBarangaysLoading] = useState(false);

  const regionOptions = useMemo(() => getRegions(), []);
  const provinceOptions = useMemo(() => getProvincesForBranchForm(geoCodes.regCode), [geoCodes.regCode]);
  const cityOptions = useMemo(() => getCities(geoCodes.provCode), [geoCodes.provCode]);

  useEffect(() => {
    let cancelled = false;
    async function hydrate() {
      const resolved = await resolveBranchAddressSelection({
        address_region: form.address_region,
        address_province: form.address_province,
        address_city: form.address_city,
        address_barangay: form.address_barangay,
      });
      if (cancelled) return;
      setGeoCodes({
        regCode: resolved.regCode || '',
        provCode: resolved.provCode || '',
        munCityCode: resolved.munCityCode || '',
      });
      // Older records stored "Davao City" as the province; store the real province instead.
      if (resolved.mappedFromHuc && resolved.provinceName) {
        setForm((prev) => (
          prev.address_province === resolved.provinceName
            ? prev
            : { ...prev, address_province: resolved.provinceName }
        ));
      }
    }
    hydrate();
    return () => { cancelled = true; };
  }, [form.address_region, form.address_province, form.address_city, form.address_barangay]);

  useEffect(() => {
    let cancelled = false;
    async function loadBarangays() {
      if (!geoCodes.munCityCode) {
        setBarangayOptions([]);
        return;
      }
      setBarangaysLoading(true);
      try {
        const rows = await getBarangays(geoCodes.munCityCode);
        if (!cancelled) setBarangayOptions(rows);
      } finally {
        if (!cancelled) setBarangaysLoading(false);
      }
    }
    loadBarangays();
    return () => { cancelled = true; };
  }, [geoCodes.munCityCode]);

  const update = (patch) => setForm((prev) => ({ ...prev, ...patch }));

  const onSelectRegion = (regCode) => {
    const region = regionOptions.find((r) => r.regCode === regCode);
    setGeoCodes({ regCode, provCode: '', munCityCode: '' });
    update({
      address_region: region?.regionName || '',
      address_province: '',
      address_city: '',
      address_barangay: '',
    });
  };

  const onSelectProvince = (provCode) => {
    const province = provinceOptions.find((r) => r.provCode === provCode);
    setGeoCodes((prev) => ({ ...prev, provCode, munCityCode: '' }));
    update({
      address_province: province?.provName || '',
      address_city: '',
      address_barangay: '',
    });
  };

  const onSelectCity = (munCityCode) => {
    const city = cityOptions.find((r) => r.munCityCode === munCityCode);
    setGeoCodes((prev) => ({ ...prev, munCityCode }));
    update({
      address_city: city?.munCityName || '',
      address_barangay: '',
    });
  };

  const onSelectBarangay = (brgyName) => {
    update({ address_barangay: brgyName });
  };

  return (
    <fieldset className="branch-form-section">
      <legend>Address</legend>
      <div className="branch-form-grid">
        <div className="form-group">
          <label htmlFor="bf-region">Region *</label>
          <select
            id="bf-region"
            className="filter-select"
            value={geoCodes.regCode}
            onChange={(e) => onSelectRegion(e.target.value)}
          >
            <option value="">Select region</option>
            {regionOptions.map((row) => (
              <option key={row.regCode} value={row.regCode}>{row.regionName}</option>
            ))}
          </select>
          {errors.address_region ? <p className="form-error">{errors.address_region}</p> : null}
        </div>
        <div className="form-group">
          <label htmlFor="bf-province">Province *</label>
          <select
            id="bf-province"
            className="filter-select"
            value={geoCodes.provCode}
            onChange={(e) => onSelectProvince(e.target.value)}
            disabled={!geoCodes.regCode}
          >
            <option value="">Select province</option>
            {provinceOptions.map((row) => (
              <option key={row.provCode} value={row.provCode}>{row.provName}</option>
            ))}
          </select>
          {errors.address_province ? <p className="form-error">{errors.address_province}</p> : null}
        </div>
        <div className="form-group">
          <label htmlFor="bf-city">City / Municipality *</label>
          <select
            id="bf-city"
            className="filter-select"
            value={geoCodes.munCityCode}
            onChange={(e) => onSelectCity(e.target.value)}
            disabled={!geoCodes.provCode}
          >
            <option value="">Select city / municipality</option>
            {cityOptions.map((row) => (
              <option key={row.munCityCode} value={row.munCityCode}>{row.munCityName}</option>
            ))}
          </select>
          {errors.address_city ? <p className="form-error">{errors.address_city}</p> : null}
        </div>
        <div className="form-group">
          <label htmlFor="bf-barangay">Barangay *</label>
          <select
            id="bf-barangay"
            className="filter-select"
            value={form.address_barangay}
            onChange={(e) => onSelectBarangay(e.target.value)}
            disabled={!geoCodes.munCityCode || barangaysLoading}
          >
            <option value="">{barangaysLoading ? 'Loading…' : 'Select barangay'}</option>
            {barangayOptions.map((row) => (
              <option key={row.brgyCode} value={String(row.brgyName || '').trim()}>
                {String(row.brgyName || '').trim()}
              </option>
            ))}
          </select>
          {errors.address_barangay ? <p className="form-error">{errors.address_barangay}</p> : null}
        </div>
        <div className="form-group branch-form-span-2">
          <label htmlFor="bf-street">Street / Sitio / Landmark</label>
          <input
            id="bf-street"
            value={form.address_street}
            onChange={(e) => update({ address_street: e.target.value })}
            placeholder="Building, street, or landmark"
          />
        </div>
        <div className="form-group">
          <label htmlFor="bf-zip">Postal / ZIP Code</label>
          <input
            id="bf-zip"
            value={form.address_zip}
            onChange={(e) => update({ address_zip: e.target.value })}
            placeholder="Optional"
          />
        </div>
      </div>
    </fieldset>
  );
}

function validateBranchForm(form) {
  const errors = {};
  if (!form.branch_name.trim()) errors.branch_name = 'Branch name is required.';
  if (!form.address_region) errors.address_region = 'Region is required.';
  if (!form.address_province) errors.address_province = 'Province is required.';
  if (!form.address_city) errors.address_city = 'City / municipality is required.';
  if (!form.address_barangay) errors.address_barangay = 'Barangay is required.';
  if (!hasCoordinate(form.latitude) || !hasCoordinate(form.longitude)) {
    errors.latitude = 'Place a map pin for this branch.';
  }
  if (!form.contact_no.trim()) errors.contact_no = 'Contact number is required.';
  if (!form.email.trim()) errors.email = 'Email is required.';
  return errors;
}

function toBranchPayload(form) {
  return {
    branch_name: form.branch_name.trim(),
    address_street: form.address_street.trim() || null,
    address_barangay: form.address_barangay.trim(),
    address_city: form.address_city.trim(),
    address_province: form.address_province.trim(),
    address_region: form.address_region.trim(),
    address_zip: form.address_zip.trim() || null,
    latitude: Number(form.latitude),
    longitude: Number(form.longitude),
    contact_no: form.contact_no.trim(),
    email: form.email.trim(),
  };
}

function formFromBranch(branch) {
  return {
    branch_name: branch.branch_name || '',
    address_street: branch.address_street || '',
    address_barangay: branch.address_barangay || '',
    address_city: branch.address_city || '',
    address_province: branch.address_province || '',
    address_region: branch.region || branch.address_region || '',
    address_zip: branch.address_zip || '',
    latitude: branch.latitude != null ? String(branch.latitude) : '',
    longitude: branch.longitude != null ? String(branch.longitude) : '',
    contact_no: branch.contact_no || branch.phone || '',
    email: branch.email || '',
  };
}

function BranchFormModal({
  title,
  initial,
  branchCode,
  saving,
  onCancel,
  onSubmit,
}) {
  const [form, setForm] = useState(initial || EMPTY_BRANCH_FORM);
  const [errors, setErrors] = useState({});

  useEffect(() => {
    setForm(initial || EMPTY_BRANCH_FORM);
    setErrors({});
  }, [initial]);

  const handleLocationTracked = useCallback(async ({ lat, lng }) => {
    const res = await reverseGeocodeLocation({ lat, lng });
    if (!res?.success || !res?.data) return;
    const raw = res.data;
    const resolved = await resolveBranchAddressSelection({
      address_region: raw.address_region || '',
      address_province: raw.address_province || '',
      address_city: raw.address_city || '',
      address_barangay: raw.address_barangay || '',
    });
    // Fill only region, province, city, and barangay; never touch street/sitio/landmark.
    setForm((prev) => ({
      ...prev,
      address_region: resolved.regionName || raw.address_region || prev.address_region,
      address_province: resolved.provinceName || raw.address_province || prev.address_province,
      address_city: resolved.cityName || raw.address_city || prev.address_city,
      address_barangay: resolved.barangayName || raw.address_barangay || prev.address_barangay,
    }));
  }, []);

  const handleSubmit = (event) => {
    event.preventDefault();
    const nextErrors = validateBranchForm(form);
    setErrors(nextErrors);
    if (Object.keys(nextErrors).length) return;
    onSubmit(toBranchPayload(form));
  };

  return createPortal(
    <div className="modal-overlay" onClick={() => !saving && onCancel()}>
      <div
        className="modal-content modal-content--wide branch-form-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="branch-form-title"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="branch-form-header">
          <h2 id="branch-form-title" className="branch-form-title">{title}</h2>
          {branchCode ? (
            <p className="branch-form-subtitle">
              Branch Code <strong style={{ fontFamily: 'monospace' }}>{branchCode}</strong> is permanent and cannot be changed.
            </p>
          ) : null}
        </header>

        <form onSubmit={handleSubmit}>
          <div className="branch-form-body">
            <fieldset className="branch-form-section">
              <legend>Branch details</legend>
              <div className="branch-form-grid">
                <div className="form-group branch-form-span-2">
                  <label htmlFor="bf-name">Branch Name *</label>
                  <input
                    id="bf-name"
                    value={form.branch_name}
                    onChange={(e) => setForm((prev) => ({ ...prev, branch_name: e.target.value }))}
                    required
                  />
                  {errors.branch_name ? <p className="form-error">{errors.branch_name}</p> : null}
                </div>
                <div className="form-group">
                  <label htmlFor="bf-phone">Contact Number *</label>
                  <input
                    id="bf-phone"
                    value={form.contact_no}
                    onChange={(e) => setForm((prev) => ({ ...prev, contact_no: e.target.value }))}
                    placeholder="09XX XXX XXXX"
                    required
                  />
                  {errors.contact_no ? <p className="form-error">{errors.contact_no}</p> : null}
                </div>
                <div className="form-group">
                  <label htmlFor="bf-email">Email *</label>
                  <input
                    id="bf-email"
                    type="email"
                    value={form.email}
                    onChange={(e) => setForm((prev) => ({ ...prev, email: e.target.value }))}
                    required
                  />
                  {errors.email ? <p className="form-error">{errors.email}</p> : null}
                </div>
              </div>
            </fieldset>

            <BranchAddressForm form={form} setForm={setForm} errors={errors} />

            <fieldset className="branch-form-section">
              <legend>Map location *</legend>
              <BranchMapPinPicker
                latitude={form.latitude}
                longitude={form.longitude}
                onChange={({ latitude, longitude }) => setForm((prev) => ({ ...prev, latitude, longitude }))}
                onLocationTracked={handleLocationTracked}
              />
              {errors.latitude ? <p className="form-error">{errors.latitude}</p> : null}
            </fieldset>
          </div>

          <div className="branch-form-footer">
            <button type="button" className="button secondary" disabled={saving} onClick={onCancel}>Cancel</button>
            <button type="submit" className="button" disabled={saving}>
              {saving ? 'Saving…' : 'Save Branch'}
            </button>
          </div>
        </form>
      </div>
    </div>,
    document.body
  );
}

export function BranchListPage({ navigate, showToast, adminBase = DEFAULT_ADMIN_BASE }) {
  const [branches, setBranches] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [branchFormOpen, setBranchFormOpen] = useState(false);
  const [branchForm, setBranchForm] = useState(EMPTY_BRANCH_FORM);
  const [editingBranch, setEditingBranch] = useState(null);
  const [savingBranch, setSavingBranch] = useState(false);
  const pagination = usePagination(branches);
  const paginatedBranches = pagination.paginatedData;

  const loadBranches = useCallback(async () => {
    setLoading(true);
    try {
      const response = await apiClient.get('/branches');
      if (response.data.success) {
        setBranches(response.data.data || []);
        setError(null);
      } else {
        setError(response.data.message || 'Failed to load branches');
      }
    } catch (err) {
      console.error('Error fetching branches:', err);
      setError('Failed to load branches');
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    loadBranches();
  }, [loadBranches]);

  const openCreateBranch = () => {
    setEditingBranch(null);
    setBranchForm(EMPTY_BRANCH_FORM);
    setBranchFormOpen(true);
  };

  const openEditBranch = (branch) => {
    setEditingBranch(branch);
    setBranchForm(formFromBranch(branch));
    setBranchFormOpen(true);
  };

  const openViewBranch = (branch) => {
    navigate(`${adminBase}/branches/${branch.branch_id}`);
  };

  const saveBranch = async (payload) => {
    setSavingBranch(true);
    try {
      if (editingBranch?.branch_id) {
        await apiClient.put(`/branches/${editingBranch.branch_id}`, payload);
        showToast('Branch updated.', 'success');
      } else {
        const res = await apiClient.post('/branches', payload);
        const code = res.data?.data?.branch_code;
        showToast(code ? `Branch created (${code}).` : 'Branch created.', 'success');
      }
      setBranchFormOpen(false);
      setEditingBranch(null);
      loadBranches();
    } catch (err) {
      showToast(err.response?.data?.message || 'Failed to save branch.', 'error');
    } finally {
      setSavingBranch(false);
    }
  };

  if (loading) {
    return <div className="page"><LoadingState message="Loading branches..." /></div>;
  }
  if (error) {
    return (
      <div className="page">
        <section className="panel content-panel relative overflow-hidden">
          <div className="list-section-header"><h3>All Branches</h3></div>
          <div style={{ padding: 40, textAlign: 'center', color: '#dc2626' }}>{error}</div>
        </section>
      </div>
    );
  }

  return (
    <div className="page">
      <section className="panel content-panel relative overflow-hidden">
        <div className="list-section-header">
          <div>
            <h3>
              All Branches{' '}
              <span className="text-ink/70" style={{ fontWeight: 400, fontSize: '0.88rem' }}>
                ({branches.length})
              </span>
            </h3>
          </div>
          <button className="button" type="button" onClick={openCreateBranch}>+ Add Branch</button>
        </div>

        <div className="corvex-table-wrapper">
          <table className="corvex-table corvex-table-branches">
            <thead>
              <tr>
                <th className="cell-name">Branch</th>
                <th className="cell-address">Address</th>
                <th className="cell-contact">Contact</th>
                <th className="cell-status">Status</th>
                <th className="cell-actions">Actions</th>
              </tr>
            </thead>
            <tbody>
              {branches.length === 0 ? (
                <tr>
                  <td colSpan="5" style={{ textAlign: 'center', padding: 40, color: 'var(--text-secondary)' }}>
                    No branches found
                  </td>
                </tr>
              ) : paginatedBranches.map((b) => (
                <tr
                  key={b.branch_id}
                  className="clickable-row"
                  onClick={() => openViewBranch(b)}
                >
                  <td className="cell-name">
                    <strong>{b.branch_name}</strong>
                    <span className="user-meta-id" style={{ fontFamily: 'monospace' }}>
                      {b.branch_code || '—'}
                    </span>
                  </td>
                  <td className="cell-address" title={b.address}>{b.address || '—'}</td>
                  <td
                    className="cell-contact"
                    title={[formatPhone(b.contact_no || b.phone), b.email].filter(Boolean).join(' · ')}
                  >
                    <span className="contact-phone">{formatPhone(b.contact_no || b.phone)}</span>
                    {b.email ? <span className="user-meta-id">{b.email}</span> : null}
                  </td>
                  <td className="cell-status">
                    <StatusBadge status={b.status} />
                    {b.operations_state && b.operations_state !== 'operating' ? (
                      <span className="user-meta-id" style={{ display: 'block' }}>
                        {b.operations_state}
                      </span>
                    ) : null}
                  </td>
                  <td className="table-actions cell-actions" onClick={(e) => e.stopPropagation()}>
                    <RowActionsMenu
                      label={`Actions for ${b.branch_name}`}
                      items={[
                        { key: 'view', label: 'View Details', onSelect: () => openViewBranch(b) },
                        { key: 'edit', label: 'Edit Branch', onSelect: () => openEditBranch(b) },
                      ]}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <Pagination {...pagination} />
      </section>

      {branchFormOpen ? (
        <BranchFormModal
          title={editingBranch ? 'Edit Branch' : 'Add Branch'}
          initial={branchForm}
          branchCode={editingBranch?.branch_code || null}
          saving={savingBranch}
          onCancel={() => { if (!savingBranch) { setBranchFormOpen(false); setEditingBranch(null); } }}
          onSubmit={saveBranch}
        />
      ) : null}
    </div>
  );
}

const TEAM_ROLE_ORDER = ['Branch Manager', 'Sales Staff', 'Collector', 'Warehouse Staff'];
const TEAM_ROLE_LABELS = {
  'Branch Manager': 'Branch manager',
  'Sales Staff': 'Sales staff',
  Collector: 'Collectors',
  'Warehouse Staff': 'Warehouse staff',
};
/** Above this many people the team list gets a search box. */
const TEAM_SEARCH_THRESHOLD = 20;
/** Max rows shown per role group at once so large teams (e.g. 1,000+) stay compact. */
const TEAM_ROLE_PAGE_SIZE = 10;

function hasText(value) {
  return value != null && String(value).trim() !== '';
}

function initialsOf(name) {
  const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return '?';
  const first = parts[0][0];
  const last = parts.length > 1 ? parts[parts.length - 1][0] : '';
  return `${first}${last}`.toUpperCase();
}

function matchesTeamQuery(person, query) {
  if (!query) return true;
  return [person.full_name, person.email, person.employee_id, person.role_name]
    .some((value) => String(value || '').toLowerCase().includes(query));
}

function groupTeamByRole(people) {
  const groups = new Map();
  people.forEach((person) => {
    const role = person.role_name || 'Staff';
    if (!groups.has(role)) groups.set(role, []);
    groups.get(role).push(person);
  });
  const rank = (role) => {
    const index = TEAM_ROLE_ORDER.indexOf(role);
    return index === -1 ? TEAM_ROLE_ORDER.length : index;
  };
  return [...groups.entries()]
    .sort(([a], [b]) => rank(a) - rank(b) || a.localeCompare(b))
    .map(([role, members]) => ({ role, label: TEAM_ROLE_LABELS[role] || role, members }));
}

function PersonChip({ name, sub }) {
  return (
    <span className="bd-person">
      <span className="bd-avatar" aria-hidden="true">{initialsOf(name)}</span>
      <span className="bd-person-text">
        <span className="bd-person-name">{name}</span>
        {sub ? <span className="bd-person-sub">{sub}</span> : null}
      </span>
    </span>
  );
}

function DetailSection({ title, rows, emptyNote = null }) {
  if (!rows.length && !emptyNote) return null;
  return (
    <section className="bd-section">
      <h2 className="bd-section-title">{title}</h2>
      {rows.length ? (
        <dl className="bd-rows">
          {rows.map((row) => (
            <div className="bd-row" key={row.key}>
              <dt className="bd-row-label">{row.label}</dt>
              <dd className="bd-row-value">{row.value}</dd>
            </div>
          ))}
        </dl>
      ) : null}
      {emptyNote}
    </section>
  );
}

function TeamMemberRow({ person }) {
  const isActive = !person.status || person.status === 'Active';
  return (
    <li className="bd-person-row">
      <span className="bd-avatar" aria-hidden="true">{initialsOf(person.full_name)}</span>
      <div className="bd-person-main">
        <p className="bd-person-name">{person.full_name}</p>
        {hasText(person.email) ? (
          <a className="bd-person-email" href={`mailto:${person.email}`}>{person.email}</a>
        ) : null}
      </div>
      {hasText(person.employee_id) ? <span className="bd-person-id">{person.employee_id}</span> : null}
      {!isActive ? <StatusBadge status={person.status} /> : null}
    </li>
  );
}

export function BranchDetailPage({
  branchId,
  navigate,
  showToast,
  adminBase = DEFAULT_ADMIN_BASE,
}) {
  const [branch, setBranch] = useState(null);
  const [loading, setLoading] = useState(true);
  const [managers, setManagers] = useState([]);
  const [assignOpen, setAssignOpen] = useState(false);
  const [managerId, setManagerId] = useState('');
  const [editOpen, setEditOpen] = useState(false);
  const [branchForm, setBranchForm] = useState(EMPTY_BRANCH_FORM);
  const [opsOpen, setOpsOpen] = useState(false);
  const [opsState, setOpsState] = useState('suspended');
  const [opsReason, setOpsReason] = useState('');
  const [opsBusy, setOpsBusy] = useState(false);
  const [savingBranch, setSavingBranch] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [branchRes, usersRes] = await Promise.all([
        apiClient.get(`/branches/${branchId}`),
        apiClient.get('/users?role=branch_manager&status=Active&limit=100'),
      ]);
      if (branchRes.data.success) {
        setBranch(branchRes.data.data);
        setManagerId(branchRes.data.data.manager_id ? String(branchRes.data.data.manager_id) : '');
      } else {
        setBranch(null);
      }
      if (usersRes.data.success) setManagers(usersRes.data.data || []);
    } catch (err) {
      showToast(err.response?.data?.message || 'Failed to load branch.', 'error');
      setBranch(null);
    }
    setLoading(false);
  }, [branchId, showToast]);

  useEffect(() => {
    load();
  }, [load]);

  const staff = branch?.staff || [];
  const hasManager = Boolean(branch?.manager_id);
  const [activeTab, setActiveTab] = useState('overview');
  const [teamQuery, setTeamQuery] = useState('');
  const [collapsedRoles, setCollapsedRoles] = useState({});
  const [rolePages, setRolePages] = useState({});

  const toggleRoleGroup = (role) => {
    setCollapsedRoles((prev) => ({ ...prev, [role]: !prev[role] }));
  };

  const setRolePage = (role, page) => {
    setRolePages((prev) => ({ ...prev, [role]: page }));
  };

  if (loading) return <LoadingState message="Loading branch…" />;
  if (!branch) {
    return (
      <EmptyState
        title="Branch not found"
        actionLabel="Back"
        onAction={() => navigate(`${adminBase}/branches`)}
      />
    );
  }

  const assignManager = async () => {
    try {
      await apiClient.put(`/branches/${branchId}`, { manager_id: managerId ? Number(managerId) : null });
      showToast('Branch manager assigned.', 'success');
      setAssignOpen(false);
      load();
    } catch (err) {
      showToast(err.response?.data?.message || 'Failed to assign manager.', 'error');
    }
  };

  const openEdit = () => {
    setBranchForm(formFromBranch(branch));
    setEditOpen(true);
  };

  const saveEdit = async (payload) => {
    setSavingBranch(true);
    try {
      await apiClient.put(`/branches/${branchId}`, payload);
      showToast('Branch updated.', 'success');
      setEditOpen(false);
      load();
    } catch (err) {
      showToast(err.response?.data?.message || 'Failed to update branch.', 'error');
    } finally {
      setSavingBranch(false);
    }
  };

  const submitOperations = async () => {
    if (opsBusy) return;
    setOpsBusy(true);
    try {
      await apiClient.post(`/branches/${branchId}/operations`, {
        operations_state: opsState,
        reason: opsReason.trim(),
      });
      showToast('Branch operations state recorded.', 'success');
      setOpsOpen(false);
      setOpsReason('');
      load();
    } catch (err) {
      showToast(err.response?.data?.message || 'Failed to record operations state.', 'error');
    } finally {
      setOpsBusy(false);
    }
  };

  const openOperations = () => {
    setOpsState(branch.operations_state === 'operating' ? 'suspended' : 'operating');
    setOpsReason('');
    setOpsOpen(true);
  };

  const phoneRaw = branch.contact_no || branch.phone;
  const isActive = branch.status === 'Active';
  const operationsNote = hasText(branch.operations_state) && branch.operations_state !== 'operating'
    ? `${branch.operations_state.charAt(0).toUpperCase()}${branch.operations_state.slice(1)}`
    : '';
  const customerCount = branch.customers?.active ?? branch.customers?.total ?? 0;

  const contactRows = [
    hasText(phoneRaw) && {
      key: 'phone',
      label: 'Phone',
      value: <a href={`tel:${String(phoneRaw).replace(/[^\d+]/g, '')}`}>{formatPhone(phoneRaw)}</a>,
    },
    hasText(branch.email) && {
      key: 'email',
      label: 'Email',
      value: <a href={`mailto:${branch.email}`}>{branch.email}</a>,
    },
  ].filter(Boolean);

  const addressRows = [
    { key: 'street', label: 'Street / landmark', value: branch.address_street },
    { key: 'barangay', label: 'Barangay', value: branch.address_barangay },
    { key: 'city', label: 'City / municipality', value: branch.address_city },
    { key: 'province', label: 'Province', value: branch.address_province },
    { key: 'region', label: 'Region', value: branch.region || branch.address_region },
    { key: 'zip', label: 'Postal code', value: branch.address_zip },
  ].filter((row) => hasText(row.value));

  const activityRows = [
    hasText(branch.last_activity_at) && {
      key: 'last_activity',
      label: 'Last activity',
      value: formatDisplayDateTime(branch.last_activity_at),
    },
    hasText(branch.created_at) && {
      key: 'created',
      label: 'Created',
      value: formatDisplayDate(branch.created_at),
    },
    hasText(branch.status_reason) && {
      key: 'status_reason',
      label: 'Status reason',
      value: branch.status_reason,
    },
    hasText(branch.status_changed_at) && {
      key: 'status_changed',
      label: 'Status changed',
      value: formatDisplayDateTime(branch.status_changed_at),
    },
  ].filter(Boolean);

  const managerRows = [{
    key: 'manager',
    label: 'Manager',
    value: hasManager ? (
      <PersonChip
        name={branch.manager_name || 'Assigned'}
        sub={branch.manager_employee_id || null}
      />
    ) : (
      <span className="bd-person">
        <span>Not assigned</span>
        <button type="button" className="bd-link-button" onClick={() => setAssignOpen(true)}>
          Assign manager
        </button>
      </span>
    ),
  }];

  const normalizedTeamQuery = teamQuery.trim().toLowerCase();
  const teamGroups = groupTeamByRole(staff.filter((person) => matchesTeamQuery(person, normalizedTeamQuery)));

  const tabs = [
    { id: 'overview', label: 'Overview' },
    { id: 'team', label: `Team (${staff.length})` },
  ];

  const onTabKeyDown = (event) => {
    if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
    event.preventDefault();
    const next = activeTab === 'overview' ? 'team' : 'overview';
    setActiveTab(next);
    document.getElementById(`bd-tab-${next}`)?.focus();
  };

  return (
    <div className="page">
      <div className="bd-page">
        <header>
          <div className="bd-back-row">
            <a
              className="bd-back"
              href={`${adminBase}/branches`}
              onClick={(event) => {
                event.preventDefault();
                navigate(`${adminBase}/branches`);
              }}
            >
              <span aria-hidden="true">←</span>
              Branches
            </a>
            <div className="bd-kebab-wrap">
              <RowActionsMenu
                label="More actions"
                triggerClassName="button bd-kebab"
                triggerChildren="⋯"
                items={[{ key: 'operations', label: 'Record operations', onSelect: openOperations }]}
              />
            </div>
          </div>

          <div className="bd-header-body">
            <div className="bd-title-block">
              <div className="bd-title-row">
                <h1 className="bd-title">{branch.branch_name}</h1>
                {hasText(branch.status) ? (
                  <p className={`bd-status${isActive ? '' : ' is-muted'}`}>
                    <span className="bd-status-dot" aria-hidden="true" />
                    {branch.status}
                    {operationsNote ? <span className="bd-status-note">· {operationsNote}</span> : null}
                  </p>
                ) : null}
              </div>
              <p className="bd-meta">
                {hasText(branch.address) ? branch.address : null}
                {branch.branch_code ? <span className="bd-code">{branch.branch_code}</span> : null}
              </p>
            </div>
            <div className="bd-actions">
              <button type="button" className="bd-btn bd-btn-primary" onClick={openEdit}>Edit branch</button>
              <button type="button" className="bd-btn bd-btn-outline" onClick={openOperations}>Record operations</button>
            </div>
          </div>

          <div className="bd-stats" aria-label="Branch totals">
            <p className="bd-stat">
              <span className="bd-stat-value">{staff.length}</span>
              <span className="bd-stat-label">staff</span>
            </p>
            <span className="bd-stat-divider" aria-hidden="true" />
            <p className="bd-stat">
              <span className="bd-stat-value">{customerCount}</span>
              <span className="bd-stat-label">customers</span>
            </p>
          </div>
        </header>

        <div className="bd-tabs" role="tablist" aria-label="Branch sections">
          {tabs.map((tab) => {
            const selected = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                id={`bd-tab-${tab.id}`}
                type="button"
                role="tab"
                className="bd-tab"
                aria-selected={selected}
                aria-controls={`bd-panel-${tab.id}`}
                tabIndex={selected ? 0 : -1}
                onClick={() => setActiveTab(tab.id)}
                onKeyDown={onTabKeyDown}
              >
                {tab.label}
              </button>
            );
          })}
        </div>

        {activeTab === 'overview' ? (
          <div className="bd-panel" role="tabpanel" id="bd-panel-overview" aria-labelledby="bd-tab-overview">
            <DetailSection title="Contact" rows={contactRows} />
            <DetailSection
              title="Address"
              rows={addressRows}
              emptyNote={addressRows.length ? null : (
                <p className="bd-muted-line">
                  <button type="button" className="bd-link-button" onClick={openEdit}>
                    Add barangay, city and province
                  </button>
                </p>
              )}
            />
            <DetailSection title="Manager" rows={managerRows} />
            <DetailSection title="Activity" rows={activityRows} />
          </div>
        ) : (
          <div className="bd-panel" role="tabpanel" id="bd-panel-team" aria-labelledby="bd-tab-team">
            {staff.length ? (
              <>
                {staff.length > TEAM_SEARCH_THRESHOLD ? (
                  <div className="bd-team-search">
                    <label htmlFor="bd-team-search">Search team</label>
                    <input
                      id="bd-team-search"
                      className="bd-input"
                      type="search"
                      placeholder="Name, email, role or employee ID"
                      value={teamQuery}
                      onChange={(event) => {
                        setTeamQuery(event.target.value);
                        setRolePages({});
                      }}
                    />
                  </div>
                ) : null}
                {teamGroups.length ? teamGroups.map((group) => {
                  const isCollapsed = Boolean(collapsedRoles[group.role]);
                  const listId = `bd-role-list-${group.role.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
                  const totalMembers = group.members.length;
                  const totalPages = Math.max(1, Math.ceil(totalMembers / TEAM_ROLE_PAGE_SIZE));
                  const currentPage = Math.min(rolePages[group.role] || 1, totalPages);
                  const startIndex = (currentPage - 1) * TEAM_ROLE_PAGE_SIZE;
                  const visibleMembers = totalMembers > TEAM_ROLE_PAGE_SIZE
                    ? group.members.slice(startIndex, startIndex + TEAM_ROLE_PAGE_SIZE)
                    : group.members;
                  const endIndex = Math.min(startIndex + visibleMembers.length, totalMembers);
                  return (
                    <section key={group.role} className="bd-group" aria-label={group.label}>
                      <button
                        type="button"
                        className="bd-group-toggle"
                        aria-expanded={!isCollapsed}
                        aria-controls={listId}
                        onClick={() => toggleRoleGroup(group.role)}
                      >
                        <span className="bd-group-title">
                          {group.label}
                          <span className="bd-group-count">{totalMembers}</span>
                        </span>
                        <span className="bd-group-chevron" aria-hidden="true">
                          <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
                            {isCollapsed ? (
                              <path d="M4 6l4 4 4-4" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
                            ) : (
                              <path d="M4 10l4-4 4 4" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
                            )}
                          </svg>
                        </span>
                      </button>
                      {!isCollapsed ? (
                        <div id={listId}>
                          <ul className="bd-people">
                            {visibleMembers.map((person) => (
                              <TeamMemberRow key={person.id} person={person} />
                            ))}
                          </ul>
                          {totalMembers > TEAM_ROLE_PAGE_SIZE ? (
                            <div className="bd-group-pager">
                              <p className="bd-group-pager-info">
                                Showing {startIndex + 1}-{endIndex} of {totalMembers}
                              </p>
                              <div className="bd-group-pager-actions">
                                <button
                                  type="button"
                                  className="bd-pager-btn"
                                  disabled={currentPage <= 1}
                                  onClick={() => setRolePage(group.role, currentPage - 1)}
                                >
                                  Previous
                                </button>
                                <button
                                  type="button"
                                  className="bd-pager-btn"
                                  disabled={currentPage >= totalPages}
                                  onClick={() => setRolePage(group.role, currentPage + 1)}
                                >
                                  Next
                                </button>
                              </div>
                            </div>
                          ) : null}
                        </div>
                      ) : null}
                    </section>
                  );
                }) : (
                  <p className="bd-muted-line">{`No one matches "${teamQuery.trim()}".`}</p>
                )}
              </>
            ) : (
              <EmptyState title="No active staff" description="Assign users to this branch in User Management." />
            )}
          </div>
        )}
      </div>

      {assignOpen && !hasManager ? createPortal(
        <div className="modal-overlay" onClick={() => setAssignOpen(false)}>
          <div className="modal-content" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 420 }}>
            <h3>Assign Branch Manager</h3>
            <p className="muted" style={{ fontSize: '0.88rem' }}>
              Only one active Branch Manager should be linked to a branch.
            </p>
            <select
              className="filter-select"
              value={managerId}
              onChange={(e) => setManagerId(e.target.value)}
              style={{ width: '100%', marginBottom: 16 }}
            >
              <option value="">Select manager</option>
              {managers.map((m) => (
                <option key={m.user_id} value={m.user_id}>
                  {m.first_name} {m.last_name}{m.employee_id ? ` (${m.employee_id})` : ''}
                </option>
              ))}
            </select>
            <div className="modal-actions">
              <button type="button" className="button secondary" onClick={() => setAssignOpen(false)}>Cancel</button>
              <button type="button" className="button" onClick={assignManager} disabled={!managerId}>Save</button>
            </div>
          </div>
        </div>,
        document.body
      ) : null}

      {opsOpen ? createPortal(
        <div className="modal-overlay" onClick={() => !opsBusy && setOpsOpen(false)}>
          <div className="modal-content" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 520 }}>
            <h3>Record Branch Operations</h3>
            <p className="muted" style={{ fontSize: '0.88rem' }}>
              Use this when the branch formally suspends or ceases operations. Prolonged inactivity is handled separately by Org Policies. Do not invent cessation without a real record.
            </p>
            <div className="form-group">
              <label htmlFor="ops-state">Operations state</label>
              <select
                id="ops-state"
                className="filter-select"
                value={opsState}
                onChange={(e) => setOpsState(e.target.value)}
              >
                <option value="operating">Operating (resume)</option>
                <option value="suspended">Suspended</option>
                <option value="ceased">Ceased</option>
              </select>
            </div>
            <div className="form-group">
              <label htmlFor="ops-reason">Reason {opsState !== 'operating' ? '*' : ''}</label>
              <textarea
                id="ops-reason"
                rows={3}
                value={opsReason}
                onChange={(e) => setOpsReason(e.target.value)}
                placeholder="e.g. Temporary suspension pending lease renewal; documented by OM on …"
              />
            </div>
            <div className="modal-actions">
              <button type="button" className="button secondary" disabled={opsBusy} onClick={() => setOpsOpen(false)}>Cancel</button>
              <button
                type="button"
                className="button"
                disabled={opsBusy || (opsState !== 'operating' && opsReason.trim().length < 5)}
                onClick={submitOperations}
              >
                {opsBusy ? 'Saving…' : 'Save Record'}
              </button>
            </div>
          </div>
        </div>,
        document.body
      ) : null}

      {editOpen ? (
        <BranchFormModal
          title="Edit Branch"
          initial={branchForm}
          branchCode={branch.branch_code}
          saving={savingBranch}
          onCancel={() => { if (!savingBranch) setEditOpen(false); }}
          onSubmit={saveEdit}
        />
      ) : null}
    </div>
  );
}
