'use strict';

/**
 * Complete PrimeAPI Service Catalog — 19 Main Categories, 83 Sub-Services.
 * Sourced directly (read-only) from GET /public/api/v1/services and /docs-download.
 *
 * All slugs are strictly allowlisted here; user input can NEVER construct arbitrary
 * upstream URLs (SSRF prevention).
 *
 * @typedef {'text'|'number'|'date'|'select'|'file'|'textarea'|'checkbox'|'multi_state'} FieldInputType
 * @typedef {{
 *   name: string,
 *   label: string,
 *   type: FieldInputType,
 *   required: boolean,
 *   hint?: string,
 *   placeholder?: string,
 *   options?: string[],
 *   sensitive?: boolean,
 *   maxLength?: number,
 *   pattern?: string,
 *   accept?: string,
 *   maxBytes?: number
 * }} ServiceParam
 * @typedef {{
 *   slug: string,
 *   categoryId: string,
 *   categoryName: string,
 *   name: string,
 *   shortDesc: string,
 *   method: 'GET'|'POST',
 *   wholesalePriceInr: number,
 *   defaultRetailPriceInr: number,
 *   responseType: 'json'|'pdf'|'image'|'otp'|'async',
 *   params: ServiceParam[],
 *   enabledByDefault: boolean,
 *   featured?: boolean,
 *   customFlow?: 'll_exam'|'ll_reset',
 *   notes?: string
 * }} ServiceDef
 * @typedef {{
 *   id: string,
 *   name: string,
 *   shortDesc: string,
 *   color: string,
 *   icon: string
 * }} CategoryDef
 */

const { PRIMEAPI_STATES } = require('../constants');

const SERVICE_CATEGORIES = Object.freeze([
  { id: 'll-exam', name: 'LL Exam', shortDesc: 'Choose Manual Exam or Automatic (API Exam)', color: '#1d4ed8', icon: 'award' },
  { id: 'driving-licence', name: 'Driving Licence Services', shortDesc: 'DL & LL PDF downloads, verification & LL password reset', color: '#2563eb', icon: 'car' },
  { id: 'aadhaar', name: 'Aadhaar Services', shortDesc: 'eKYC OTP, card print, masked mobile, NPCI seeding', color: '#7c3aed', icon: 'id-card' },
  { id: 'pan', name: 'PAN Services', shortDesc: 'PAN details, Aadhaar/PAN link, PDF & insurance lookup', color: '#e11d48', icon: 'rupee' },
  { id: 'vehicle', name: 'Vehicle Services', shortDesc: 'RC details, HD RC PDF, e-Challan & linked mobile', color: '#0891b2', icon: 'bike' },
  { id: 'voter-id', name: 'Voter ID Services', shortDesc: 'EPIC details, PDF download, mobile link & card print', color: '#059669', icon: 'badge' },
  { id: 'ration-card', name: 'Ration Card Services', shortDesc: 'Family members, ration PDF & UP Aadhaar details', color: '#ea580c', icon: 'file-text' },
  { id: 'bank', name: 'Bank Services', shortDesc: 'Account verification (pennyless) & mobile-to-bank', color: '#0d9488', icon: 'bank' },
  { id: 'upi', name: 'UPI Services', shortDesc: 'Mobile to UPI IDs & UPI handle payment analyser', color: '#4f46e5', icon: 'qr' },
  { id: 'uan', name: 'UAN / EPFO Services', shortDesc: 'Mobile to UAN, advance profile & job history', color: '#6366f1', icon: 'briefcase' },
  { id: 'ayushman', name: 'Ayushman Services', shortDesc: 'Ayushman Bharat (PM-JAY) health card PDF', color: '#16a34a', icon: 'shield' },
  { id: 'farmer', name: 'Farmer Services', shortDesc: 'Multilanguage & instant Farmer Card PDF downloads', color: '#65a30d', icon: 'leaf' },
  { id: 'business', name: 'Business / Udyam Services', shortDesc: 'MSME Udyam registration lookup & certificate PDF', color: '#d97706', icon: 'building' },
  { id: 'gst', name: 'GST Services', shortDesc: 'Full GSTIN business profile & status lookup', color: '#0284c7', icon: 'receipt' },
  { id: 'passport', name: 'Passport Services', shortDesc: 'Passport verification by file number & DOB', color: '#334155', icon: 'globe' },
  { id: 'otp', name: 'OTP Services', shortDesc: 'Send & verify SMS OTP without DLT registration', color: '#db2777', icon: 'message' },
  { id: 'certificate', name: 'Certificate Services', shortDesc: 'Bihar RTPS certificate PDF download', color: '#9333ea', icon: 'award' },
  { id: 'utility', name: 'Utility Bill Services', shortDesc: 'Bihar electricity bill PDF by CA number', color: '#ca8a04', icon: 'zap' },
  { id: 'birth-certificate', name: 'Birth Certificate Services', shortDesc: 'Check status & download (new submit paused upstream)', color: '#64748b', icon: 'star' },
  { id: 'death-certificate', name: 'Death Certificate Services', shortDesc: 'Check status & download (new submit paused upstream)', color: '#475569', icon: 'file' },
  { id: 'insurance', name: 'Insurance Services', shortDesc: "Car, bike & commercial insurance — we'll contact within an hour", color: '#0ea5e9', icon: 'shield' },
  { id: 'puc', name: 'PUC Certificate Services', shortDesc: "PUC certificate request — we'll contact within an hour for OTP", color: '#10b981', icon: 'leaf' },
  { id: 'challan', name: 'Traffic / RTO Challan Services', shortDesc: 'Pending challan quote & clearance — pay from wallet & download', color: '#b45309', icon: 'receipt' },
]);

const CATEGORY_MAP = new Map(SERVICE_CATEGORIES.map((c) => [c.id, c]));

const CATEGORY_NAME_TO_ID = new Map([
  ['Aadhaar', 'aadhaar'],
  ['Ayushman', 'ayushman'],
  ['Bank', 'bank'],
  ['Birth Certificate', 'birth-certificate'],
  ['Business', 'business'],
  ['Certificate', 'certificate'],
  ['Challan', 'challan'],
  ['Death Certificate', 'death-certificate'],
  ['Driving Licence', 'driving-licence'],
  ['Farmer', 'farmer'],
  ['GST', 'gst'],
  ['Insurance', 'insurance'],
  ['LL Exam', 'll-exam'],
  ['OTP', 'otp'],
  ['PAN', 'pan'],
  ['Passport', 'passport'],
  ['PUC', 'puc'],
  ['Ration Card', 'ration-card'],
  ['UAN', 'uan'],
  ['UPI', 'upi'],
  ['Utility', 'utility'],
  ['Vehicle', 'vehicle'],
  ['Voter ID', 'voter-id'],
]);

const SENSITIVE_FIELD_RE = /(password|otp|aadhaa?r|uid|pan|account_number|token|session_id)/i;

const BIKE_VEHICLE_TYPES = Object.freeze(['Motorcycle (2W)', 'Scooter (2W)']);

const SELECT_OPTIONS = Object.freeze({
  gender: ['Male', 'Female', 'Other'],
  card_type: ['1', '2'],
  chiptype: ['1', '2'],
  type: ['chip', 'nonchip'],
  ration_type: ['new', 'old'],
  step: ['send', 'verify'],
  with_pdf: ['0', '1'],
  insurance_type: ['3rd Party', 'Non Guaranteed'],
  vehicle_type: [
    'Motorcycle (2W)',
    'Scooter (2W)',
    'Three Wheeler (Passenger)',
    'Three Wheeler (Goods)',
    'Car / Four Wheeler (4W)',
    'Taxi / Cab',
    'Commercial Vehicle (Goods)',
    'Bus',
    'Truck',
    'Tractor',
    'E-Rickshaw',
    'Other',
  ],
  fuel_type: ['Petrol', 'Diesel'],
});

const SELECT_OPTION_LABELS = Object.freeze({
  card_type: Object.freeze({ '1': 'Smart', '2': 'Old' }),
  chiptype: Object.freeze({ '1': 'Chip', '2': 'No Chip' }),
});

const SERVICE_PARAM_OPTIONS = Object.freeze({
  'aadhaar-manual-ma:gender': ['Male', 'Female'],
  'aadhaar-manual-ma:language': ['HI', 'PA', 'GU', 'MR', 'KN', 'BN', 'TE', 'OR', 'SD', 'TA'],
  'aadhaar-manual-old-aio:gender': ['MALE', 'FEMALE'],
  'aadhaar-manual-old-aio:language': ['HI', 'PA', 'GU', 'MR', 'TA', 'KN', 'BN', 'TE', 'OR'],
  'farmer-card-pdf-multilang:language': ['en', 'hi', 'mr', 'gu', 'ta', 'te', 'kn', 'ml', 'pa', 'bn'],
  'voter-manual-ma:gender': ['Male', 'Female'],
  'voter-manual-ma:language': ['HI', 'PA', 'GU', 'MR', 'KN', 'BN', 'TE', 'OR', 'SD', 'TA'],
  'voter-manual-ma:relation': ['Father', 'Husband'],
  'voter-pdf:state': PRIMEAPI_STATES,
});

const FIELD_LABELS = Object.freeze({
  application_id: 'Application Number',
  application_no: 'Application Number',
  app_ref_num: 'Application Ref Number',
  aadhaar_number: 'Aadhaar Number (12 digits)',
  aadhaar_no: 'Aadhaar Number (12 digits)',
  aadhar_no: 'Aadhaar Number (12 digits)',
  uid: 'Aadhaar UID (12 digits)',
  uidno: 'Aadhaar UID (12 digits)',
  pan: 'PAN Number',
  pan_no: 'PAN Number',
  pan_number: 'PAN Number',
  dl_no: 'Driving Licence Number',
  dl_number: 'Driving Licence Number',
  rc_number: 'Vehicle RC Number',
  vehicle_number: 'Vehicle Number',
  vehicle: 'Vehicle Number',
  epic: 'Voter EPIC Number',
  epic_no: 'Voter EPIC Number',
  voter_card_number: 'Voter Card Number',
  state_code: 'State Code (e.g. S24, S04, U05)',
  states: 'States / Union Territories (Select one or more)',
  ration_no: 'Ration Card Number',
  ration_card_number: 'Ration Card Number',
  ration_number: 'Aadhaar / Ration Number',
  uan_number: 'UAN Number (12 digits)',
  gstin: 'GSTIN (15 characters)',
  ifsc: 'IFSC Code',
  account_number: 'Bank Account Number',
  upi_id: 'UPI ID',
  mobile: 'Mobile Number (10 digits)',
  mobile_number: 'Mobile Number (10 digits)',
  phoneNumber: 'Phone Number (E.164, e.g. +919876543210)',
  ca_number: 'CA / Consumer Number',
  file_no: 'Passport File Number',
  dob: 'Date of Birth',
  order_id: 'Order ID',
  ref_id: 'Reference ID',
  session_id: 'Session ID',
  client_ref: 'Client Reference (optional)',
  with_pdf: 'Include Base64 PDF?',
  card_type: 'Card Type',
  cardtype: 'Card Type',
  chiptype: 'Chip Type',
  ration_type: 'Ration Card Format',
  expiry: 'Expiry (Minutes, 1–30)',
  name_local: 'Name (Local Language)',
  address_local: 'Address (Local Language)',
  local_name: 'Name (Local Language)',
  local_address: 'Address (Local Language)',
  full_address: 'Full Address',
  assembly_constituency: 'Assembly Constituency',
  police_station: 'Police Station',
  part_no: 'Part Number',
  part_name: 'Part Name',
  vtc_post: 'VTC / Post Office',
  house_no: 'House Number',
  father_name: 'Father Name',
  photo: 'Photo (JPG/PNG)',
  vehicle_photo: 'Vehicle Back Number Plate Photo (optional — JPG/PNG)',
  rc_document: 'RC Document (optional — PDF, JPG, or PNG · max 4 MB)',
  signature: 'Signature Image (JPG/PNG)',
  insurance_type: 'Insurance Type',
  vehicle_type: 'Vehicle Type',
  fuel_type: 'Fuel Type',
  owner_name: 'Owner Name (optional)',
  notes: 'Additional Notes (optional)',
  terms_accepted: 'I have read and agree to the Terms & Disclaimer.',
});

function humanizeFieldName(name) {
  if (FIELD_LABELS[name]) return FIELD_LABELS[name];
  return String(name)
    .replace(/_/g, ' ')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/\b\w/g, (m) => m.toUpperCase());
}

/**
 * Computes sensible default retail pricing while keeping explicit overrides:
 * - Free follow-up / verify endpoints stay ₹0
 * - LL Exam Pass stays ₹100 (user requirement)
 * - LL Exam Pass Password Reset stays ₹20 (user requirement)
 * - Other paid services default to ~2x wholesale rounded cleanly up to nearest ₹5 (min ₹10).
 */
function defaultRetailPrice(slug, wholesale) {
  if (slug === 'll-exam-pass' || slug === 'll-exam-pass-manual') return 100;
  if (slug === 'll-exam-pass-password-reset') return 20;
  if (slug === 'vehicle-puc-request') return 120;
  const w = Number(wholesale || 0);
  if (w <= 0) return 0;
  if (w < 3) return Math.ceil(w * 3);
  return Math.max(10, Math.ceil((w * 2) / 5) * 5);
}

/**
 * Parses compact param strings like "application_id:string*" into rich ServiceParam specs.
 * @param {string} raw
 * @returns {ServiceParam}
 */
function parseParamSpec(raw, slug = '') {
  const required = raw.endsWith('*');
  const body = required ? raw.slice(0, -1) : raw;
  const [name, rawType] = body.split(':');
  const overrideOptions = SERVICE_PARAM_OPTIONS[`${slug}:${name}`];
  const resolvedOptions = overrideOptions || SELECT_OPTIONS[name] || undefined;
  /** @type {FieldInputType} */
  let type = 'text';
  if (rawType === 'file') type = 'file';
  else if (rawType === 'checkbox') type = 'checkbox';
  else if (rawType === 'multi_state') type = 'multi_state';
  else if (resolvedOptions) type = 'select';
  else if (rawType === 'integer') type = 'number';
  else if (name === 'dob') type = 'text';
  else if (name === 'address' || name === 'full_address' || name === 'address_local' || name === 'local_address' || name === 'notes') type = 'textarea';

  const isRcDoc = name === 'rc_document';
  return {
    name,
    label: humanizeFieldName(name),
    type,
    required,
    options: type === 'multi_state' ? [...PRIMEAPI_STATES] : resolvedOptions,
    optionLabels: SELECT_OPTION_LABELS[name] || undefined,
    sensitive: SENSITIVE_FIELD_RE.test(name),
    accept: isRcDoc ? 'application/pdf,image/jpeg,image/png' : type === 'file' ? 'image/jpeg,image/png' : undefined,
    maxBytes: isRcDoc ? 4 * 1024 * 1024 : undefined,
    placeholder:
      name === 'dob'
        ? 'DD-MM-YYYY or DD/MM/YYYY'
        : name === 'application_id' || name === 'application_no'
          ? 'e.g. 5368219526'
          : name === 'phoneNumber'
          ? '+919876543210'
          : name === 'mobile_number' || name === 'mobile'
            ? '9876543210'
            : name === 'vehicle_number' || name === 'rc_number' || name === 'vehicle'
              ? 'DL01AB1234'
              : name === 'pan' || name === 'pan_no' || name === 'pan_number'
                ? 'ABCDE1234F'
                : name === 'aadhaar_number' || name === 'aadhaar_no' || name === 'aadhar_no'
                  ? '123456789012'
                  : name === 'ifsc'
                    ? 'SBIN0001234'
                    : name === 'gstin'
                      ? '22AAAAA0000A1Z5'
                      : name === 'upi_id'
                        ? 'name@oksbi'
                        : undefined,
    maxLength: type === 'file' || type === 'checkbox' ? undefined : name === 'application_id' ? 16 : type === 'textarea' ? 400 : 120,
  };
}

const HOT_SERVICE_SLUGS = Object.freeze([
  'll-exam-pass',
  'll-exam-pass-manual',
  'voter-mobile-link-instant-2',
  'rc-hd-pdf',
  'dl-pdf-s7',
  'vehicle-puc-request',
  'traffic-rto-challan',
]);

const FEATURED_SLUGS = new Set(HOT_SERVICE_SLUGS);

// All 82 catalog services extracted read-only from PrimeAPI GET /public/api/v1/services & docs-download (+ 3 local callback services = 85 total).
const RAW_SERVICES = [
  // Aadhaar (9)
  ['Aadhaar', 'aadhar-advance-details-with-photo', 'Aadhaar Advance Details With Photo (OTP)', 'POST', 5, 'image', ['step:string*', 'uidno:string*', 'otp:string', 'token:string'], 'Advance Aadhaar details with resident photo in two calls.', '2-step OTP: step=send returns token (free); step=verify charges ₹5 for photo & eKYC.'],
  ['Aadhaar', 'aadhaar-otp-send', 'Aadhaar eKYC - Send OTP', 'POST', 5, 'otp', ['step:string*', 'uid:string*', 'otp:string', 'session_id:string'], 'Send OTP to Aadhaar-linked mobile and get session_id.', 'Step 1 of 2 — returns session_id.'],
  ['Aadhaar', 'aadhaar-otp-verify', 'Aadhaar eKYC - Verify OTP', 'POST', 0, 'otp', ['step:string*', 'uid:string*', 'otp:string', 'session_id:string'], 'Verify OTP with session_id to get KYC profile (free).', 'Step 2 of 2 — free follow-up.'],
  ['Aadhaar', 'aadhaar-manual-ma', 'Aadhaar Manual New (Card Print)', 'POST', 5, 'pdf', ['aadhar_no:string*', 'name:string*', 'father_name:string*', 'dob:string*', 'gender:string*', 'address:string*', 'language:string*', 'photo:file*', 'name_local:string', 'address_local:string', 'pincode:string', 'reference:string'], 'Generate printed Aadhaar card PDF (new format) + photo.', 'Returns base64 PDF (may return 202 pending).'],
  ['Aadhaar', 'aadhaar-manual-old-aio', 'Aadhaar Manual Old (Card Print)', 'POST', 5, 'pdf', ['aadhaar_no:string*', 'name:string*', 'father_name:string', 'gender:string*', 'dob:string*', 'language:string', 'full_address:string', 'house_no:string', 'street:string', 'vtc_post:string', 'district:string', 'state:string', 'pincode:string', 'local_name:string', 'local_address:string', 'photo:file'], 'Generate printed Aadhaar card PDF (old format).', 'Provide full_address or address components.'],
  ['Aadhaar', 'aadhaar-to-mask-mobile-s7', 'Aadhaar Masked Mobile Number', 'GET', 2, 'json', ['aadhaar_number:string*'], 'Get masked mobile number linked with 12-digit Aadhaar.'],
  ['Aadhaar', 'aadhaar-number-search-s2', 'Aadhaar Number To Advance Details', 'GET', 5, 'json', ['aadhaar_number:string*'], 'Get records linked with 12-digit Aadhaar (name, address, circle).'],
  ['Aadhaar', 'npci-aadhaar-seeding-s7', 'NPCI Aadhaar Seeding Status S1', 'GET', 5, 'json', ['aadhaar_number:string*'], 'Check NPCI Aadhaar bank seeding status (active/seeded).'],
  ['Aadhaar', 'aadhaar-npci-status', 'NPCI Aadhaar Seeding Status S2', 'GET', 7, 'json', ['aadhaar_number:string*'], 'Verify whether Aadhaar is seeded and active in NPCI.'],

  // Ayushman (1)
  ['Ayushman', 'ayushman-card-pdf', 'Ayushman Card PDF', 'GET', 18, 'pdf', ['aadhaar_number:string*', 'state:string*'], 'Download Ayushman Bharat (PM-JAY) card PDF.'],

  // Bank (3)
  ['Bank', 'bank-account-validation', 'Bank Account Verification S1', 'POST', 7, 'json', ['account_number:string*', 'ifsc:string*'], 'Validate bank account + IFSC and return account holder name.'],
  ['Bank', 'bank-verification-pennyless', 'Bank Account Verification S2', 'POST', 7, 'json', ['account_number:string*', 'ifsc:string*'], 'Penny-less bank account verification via account + IFSC.'],
  ['Bank', 'mobile-to-account', 'Mobile Number To Bank Account', 'POST', 10, 'json', ['mobile_number:string*'], 'Find UPI handle, bank, and IFSC linked to a mobile number.'],

  // Birth Certificate (2 — status/download only; new submit paused upstream)
  ['Birth Certificate', 'birth-cert-status', 'Birth Certificate - Check Status', 'GET', 0, 'async', ['order_id:string*', 'with_pdf:string'], 'Check status of an existing birth certificate order (free).', 'New submissions are currently paused upstream.'],
  ['Birth Certificate', 'birth-cert-download', 'Birth Certificate - Download PDF', 'GET', 0, 'pdf', ['order_id:string*'], 'Download completed birth certificate PDF (kept 48h).', 'New submissions are currently paused upstream.'],

  // Business (2)
  ['Business', 'msme-pdf', 'Udyam Certificate PDF Download', 'GET', 13, 'pdf', ['pan:string*'], 'Retrieve Udyam registration number & certificate link from PAN.'],
  ['Business', 'udyam-by-mobile', 'Udyam Registration By Mobile', 'GET', 10, 'json', ['mobile:string*'], 'Fetch Udyam registration number & enterprise name by mobile.'],

  // Certificate (1)
  ['Certificate', 'bihar-rtps-pdf', 'Bihar RTPS PDF', 'GET', 4, 'pdf', ['app_ref_num:string*', 'name:string*'], 'Fetch Bihar RTPS certificate PDF by ref number & name.'],

  // Death Certificate (2 — status/download only; new submit paused upstream)
  ['Death Certificate', 'death-cert-status', 'Death Certificate - Check Status', 'GET', 0, 'async', ['order_id:string*', 'with_pdf:string'], 'Check status of an existing death certificate order (free).', 'New submissions are currently paused upstream.'],
  ['Death Certificate', 'death-cert-download', 'Death Certificate - Download PDF', 'GET', 0, 'pdf', ['order_id:string*'], 'Download completed death certificate PDF (kept 48h).', 'New submissions are currently paused upstream.'],

  // LL Exam (2 — Manual Exam & Automatic API Exam)
  ['LL Exam', 'll-exam-pass-manual', 'Manual Exam', 'POST', 0, 'async', ['application_id:string*', 'password:string*', 'dob:string*', 'state:string*', 'photo:file'], 'Learner Licence exam completed manually by our team with proof screenshot.', 'Processed manually by our desk. Stored in spreadsheet, emailed to admin, and proof screenshot uploaded upon completion.', 'll_exam'],
  ['LL Exam', 'll-exam-pass', 'LL Exam Pass — Automatic (API Exam)', 'POST', 40, 'async', ['application_id:string*', 'password:string*', 'dob:string*', 'state:string*', 'photo:file'], 'Automated Learner Licence exam pass order with live API tracking.', 'Uses dedicated LL Exam checkout, wallet pay & live API status tracking.', 'll_exam'],

  // Driving Licence (7)
  ['Driving Licence', 'll-exam-pass-screenshot', 'LL Exam Pass - Screenshot', 'POST', 0, 'image', ['order_id:string*'], 'Download result screenshot of completed LL Exam Pass order.'],
  ['Driving Licence', 'll-exam-pass-password-reset', 'LL Exam Pass Password Reset', 'POST', 2, 'async', ['application_id:string*'], 'Resend LL test password SMS for an active order.', 'Allowed once per application per day (IST).', 'll_reset'],
  ['Driving Licence', 'dl-pdf-s7', 'Driving Licence PDF S1', 'GET', 5, 'pdf', ['dl_number:string*', 'dob:string*', 'card_type:string*'], 'Get DL PDF by number, DOB (DD-MM-YYYY), and card type (Smart or Old).'],
  ['Driving Licence', 'dl-advance-pdf-with-photo', 'Driving Licence PDF S2', 'POST', 9, 'pdf', ['dl_no:string*', 'dob:string*'], 'High-quality DL card PDF with applicant photo.'],
  ['Driving Licence', 'dl-hd-pdf-instant', 'Driving Licence PDF S3', 'GET', 8, 'pdf', ['dl_number:string*', 'dob:string*', 'chiptype:string'], 'Instant high-quality DL PDF download.'],
  ['Driving Licence', 'dl-advance-verification-with-photo', 'DL Verification With Photo', 'POST', 6, 'image', ['dl_no:string*', 'dob:string*'], 'Advance DL verification returning photo and signature.'],
  ['Driving Licence', 'll-application-pdf', 'Learner Licence PDF Download', 'GET', 10, 'pdf', ['application_no:string*'], 'Download Learner Licence (LL) application PDF.'],

  // Farmer (2)
  ['Farmer', 'farmer-card-pdf-multilang', 'Farmer Card PDF S1 (Multilang)', 'GET', 9, 'pdf', ['aadhaar_number:string*', 'state:string*', 'language:string'], 'Get multilang Farmer Card PDF by Aadhaar, state & language.'],
  ['Farmer', 'farmer-pdf-instant', 'Farmer Card PDF S2 (Instant)', 'GET', 8, 'pdf', ['aadhaar_number:string*', 'state:string'], 'Get Farmer Card PDF by Aadhaar and optional state.'],

  // GST (1)
  ['GST', 'gstin-full-profile', 'GSTIN Full Profile', 'POST', 7, 'json', ['gstin:string*'], 'Fetch legal/trade name, status, reg date & full GST profile.'],

  // OTP (2)
  ['OTP', 'mobile-otp-send', 'Send SMS OTP (No DLT)', 'POST', 1.35, 'otp', ['phoneNumber:string*', 'expiry:string'], 'Send server-generated SMS OTP (E.164 phoneNumber, 1–30 min).', 'Step 1 of 2 — returns ref_id.'],
  ['OTP', 'mobile-otp-verify', 'Verify SMS OTP (No DLT)', 'POST', 0, 'otp', ['ref_id:string*', 'otp:string*'], 'Verify SMS OTP against ref_id returned by send step (free).', 'Step 2 of 2 — free follow-up.'],

  // PAN (11)
  ['PAN', 'aadhaar-to-pan-mask', 'Aadhaar To Masked PAN', 'POST', 4, 'json', ['aadhaar_number:string*'], 'Returns masked PAN linked to 12-digit Aadhaar.'],
  ['PAN', 'aadhaar-to-pan-find-s7', 'Aadhaar To PAN Number S1', 'GET', 4, 'json', ['aadhaar_number:string*'], 'Find PAN number linked with 12-digit Aadhaar.'],
  ['PAN', 'aadhaar-to-pan-2', 'Aadhaar To PAN Number S2', 'GET', 4, 'json', ['aadhaar_number:string*'], 'Get full unmasked PAN linked with Aadhaar.'],
  ['PAN', 'mobile-to-pan-find-s7', 'Mobile Number To PAN', 'GET', 8, 'json', ['mobile_number:string*', 'name:string*'], 'Find PAN number linked with 10-digit mobile + name.'],
  ['PAN', 'pan-to-name-dob-s7', 'PAN Card Details S1', 'GET', 3, 'json', ['pan:string*'], 'Verify PAN and return full name and date of birth.'],
  ['PAN', 'pan-details-v1', 'PAN Card Details S2', 'POST', 6, 'json', ['pan:string*'], 'Fetch full PAN holder details for a PAN number.'],
  ['PAN', 'pan-manual-ma', 'PAN Manual (Card Print)', 'POST', 5, 'pdf', ['pan_no:string*', 'name:string*', 'father_name:string*', 'dob:string*', 'gender:string*', 'photo:file*', 'signature:file*', 'reference:string'], 'Generate printed PAN card PDF from details + photo + signature.', 'May return 202 pending.'],
  ['PAN', 'pan-pdf-instant', 'PAN PDF Instant', 'POST', 30, 'pdf', ['pan_number:string*', 'signature:file*'], 'Instant PAN card PDF from PAN number + signature image.'],
  ['PAN', 'pan-to-aadhaar-v2', 'PAN To Aadhaar Number S1', 'POST', 9, 'json', ['pan:string*'], 'Get Aadhaar number linked to a PAN.'],
  ['PAN', 'advance-pan-to-aadhaar-s2', 'PAN To Aadhaar Number S2', 'POST', 9, 'json', ['pan_number:string*'], 'Get Aadhaar & full profile linked with PAN.'],
  ['PAN', 'pan-to-insurance', 'PAN To Insurance', 'POST', 8, 'json', ['pan_number:string*'], 'Find insurance policies linked to a PAN.'],

  // Passport (1)
  ['Passport', 'passport-verification', 'Passport Verification', 'POST', 10, 'json', ['file_no:string*', 'dob:string*'], 'Verify passport details by file number and DOB.'],

  // Ration Card (8)
  ['Ration Card', 'aadhaar-to-ration-details', 'Aadhaar To Ration Details', 'GET', 10, 'json', ['aadhaar_number:string*'], 'Get ration card details & family members from Aadhaar.'],
  ['Ration Card', 'aadhaar-to-ration-pdf-s7', 'Aadhaar To Ration PDF S1', 'GET', 4, 'pdf', ['aadhaar_number:string*'], 'Get ration card PDF linked with Aadhaar.'],
  ['Ration Card', 'aadhaar-ration-pdf', 'Aadhaar To Ration PDF S2', 'GET', 10, 'pdf', ['aadhaar_number:string*', 'ration_type:string*'], 'Get ration card PDF from Aadhaar + ration_type (new/old).'],
  ['Ration Card', 'ration-to-details', 'Ration Card Details With Members', 'GET', 7, 'json', ['ration_no:string*'], 'Get ration card details and full family member list.'],
  ['Ration Card', 'ration-no-to-ration-pdf-s7', 'Ration Card PDF S1', 'GET', 3, 'pdf', ['ration_card_number:string*'], 'Get ration card PDF by ration card number.'],
  ['Ration Card', 'ration-pdf-instant', 'Ration Card PDF S2', 'GET', 7, 'pdf', ['ration_number:string*'], 'Get ration card PDF by Aadhaar or ration number.'],
  ['Ration Card', 'up-ration-to-aadhaar-s7', 'UP Ration To Aadhaar S1', 'GET', 15, 'json', ['ration_card_number:string*'], 'Get UP 12-digit ration card applicant & member details.'],
  ['Ration Card', 'up-ration-to-aadhaar-v2', 'UP Ration To Aadhaar S2', 'POST', 18, 'json', ['ration_no:string*'], 'Get Aadhaar numbers of members of a UP ration card.'],

  // UAN (3)
  ['UAN', 'uan-employment-history-v2', 'EPFO UAN Employment History', 'POST', 11, 'json', ['uan_number:string*'], 'Employment history (employers, join/exit dates) for a UAN.'],
  ['UAN', 'mobile-to-uan-v2', 'Mobile Number To UAN', 'POST', 9, 'json', ['mobile_number:string*'], 'Find UAN linked to a mobile number.'],
  ['UAN', 'uan-advance-profile', 'UAN Advance Profile', 'POST', 11, 'json', ['uan_number:string*'], 'Fetch advance profile of a UAN holder.'],

  // UPI (3)
  ['UPI', 'mobile-to-multiple-upi-s2', 'Mobile To UPI IDs S1', 'POST', 13, 'json', ['mobile:string*'], 'Retrieve multiple UPI IDs linked with a mobile number.'],
  ['UPI', 'mobile-to-verified-upi', 'Mobile To UPI IDs S2', 'POST', 8, 'json', ['mobile_number:string*'], 'Retrieve verified UPI IDs linked to a mobile number.'],
  ['UPI', 'upi-id-payment-analyser-s2', 'UPI ID Payment Analyser', 'POST', 7, 'json', ['upi_id:string*'], 'Fetch primary details linked with a UPI ID (name, bank, IFSC).'],

  // Utility (1)
  ['Utility', 'bihar-electricity-bill-pdf', 'Bihar Electricity Bill PDF', 'GET', 5, 'pdf', ['ca_number:string*'], 'Download latest Bihar electricity bill PDF by CA number.'],

  // Vehicle (14)
  ['Vehicle', 'mobile-to-challan', 'Mobile To Challan Details', 'POST', 7, 'json', ['mobile_number:string*'], 'Traffic challans linked to a mobile number.'],
  ['Vehicle', 'vehicle-challan-info-s2', 'Vehicle Challan Details S1', 'GET', 7, 'json', ['vehicle:string*'], 'Get all pending and paid e-challans for a vehicle.'],
  ['Vehicle', 'challan-status', 'Vehicle Challan Details S2', 'POST', 7, 'json', ['vehicle_number:string*'], 'Fetch pending and paid traffic challans of a vehicle.'],
  ['Vehicle', 'vehicle-to-challan', 'Vehicle Challan Details S3', 'POST', 7, 'json', ['vehicle_number:string*'], 'Detailed traffic challan list for a vehicle.'],
  ['Vehicle', 'rc-to-mobile', 'Vehicle Number To Mobile S1', 'POST', 7, 'json', ['vehicle_number:string*'], 'Mobile number registered with a vehicle RC.'],
  ['Vehicle', 'vehicle-number-search', 'Vehicle Number To Mobile S2', 'GET', 7, 'json', ['vehicle_number:string*'], 'Get mobile number linked with a vehicle number.'],
  ['Vehicle', 'vahan-number-to-mobile', 'Vehicle Number To Mobile S3', 'GET', 8, 'json', ['vehicle_number:string*'], 'Get mobile number linked with vehicle registration number.'],
  ['Vehicle', 'rc-details-s7', 'Vehicle RC Details S1', 'GET', 4, 'json', ['vehicle_number:string*'], 'Get RC details (owner, address, make, model).'],
  ['Vehicle', 'rc-verification', 'Vehicle RC Details S2', 'POST', 8, 'json', ['rc_number:string*'], 'Vehicle RC verification (owner, father, details).'],
  ['Vehicle', 'vehicle-rc-verification', 'Vehicle RC Details S3', 'POST', 7, 'json', ['rc_number:string*'], 'Fetch vehicle RC details from VAHAN.'],
  ['Vehicle', 'rc-hd-pdf', 'Vehicle RC PDF S1 (HD)', 'POST', 10, 'pdf', ['rc_number:string*'], 'Vehicle RC high quality HD PDF (front & back).'],
  ['Vehicle', 'rc-pdf-instant', 'Vehicle RC PDF S2 (Instant)', 'GET', 8, 'pdf', ['rc_number:string*', 'cardtype:integer', 'chiptype:integer'], 'Instant Vehicle RC PDF with optional card/chip type.'],
  ['Vehicle', 'rc-pdf-pro-brandapi', 'Vehicle RC PDF S3 (Pro)', 'GET', 10, 'pdf', ['vehicle_number:string*', 'type:string'], 'Vehicle RC PDF with card type (chip or nonchip).'],
  ['Vehicle', 'rc-father-name-s7', 'Vehicle RC To Father Name', 'GET', 4, 'json', ['rc_number:string*'], 'Verify vehicle RC and retrieve father name.'],

  // Voter ID (8)
  ['Voter ID', 'voter-mobile-link-instant-2', 'Voter Card Mobile Link', 'GET', 11, 'json', ['epic:string*', 'mobile:string*'], 'Link 10-digit mobile number to voter EPIC instantly.'],
  ['Voter ID', 'voter-pdf', 'Voter Card PDF S1 - Request', 'POST', 25, 'async', ['epic:string*', 'state:string*', 'client_ref:string'], 'Submit Voter PDF order (team prepares PDF; kept 48h).', 'Step 1 of 3 — returns order_id (PENDING).'],
  ['Voter ID', 'voter-pdf-status', 'Voter Card PDF S1 - Status', 'GET', 0, 'async', ['order_id:string*', 'with_pdf:string'], 'Check Voter PDF order status (with_pdf=1 includes PDF).', 'Step 2 of 3 — free follow-up.'],
  ['Voter ID', 'voter-pdf-download', 'Voter Card PDF S1 - Download', 'GET', 0, 'pdf', ['order_id:string*'], 'Download completed Voter PDF (available 48h, free).', 'Step 3 of 3 — free follow-up.'],
  ['Voter ID', 'voter-pdf-instant', 'Voter Card PDF S2 (Instant)', 'POST', 25, 'pdf', ['epic:string*', 'photo:file*'], 'Instant voter card PDF from EPIC + photo.'],
  ['Voter ID', 'voter-name-s7', 'Voter ID To Details S1', 'GET', 2, 'json', ['voter_card_number:string*', 'state_code:string*'], 'Get voter name, relation, constituency & polling booth.'],
  ['Voter ID', 'voter-full-details', 'Voter ID To Details S2', 'GET', 6, 'json', ['epic:string*'], 'Fetch full voter details list by EPIC number.'],
  ['Voter ID', 'voter-manual-ma', 'Voter Manual (Card Print)', 'POST', 5, 'pdf', ['name:string*', 'gender:string*', 'dob:string*', 'father_name:string*', 'epic_no:string*', 'tahsil:string*', 'address:string*', 'language:string*', 'photo:file*', 'relation:string', 'police_station:string', 'assembly_constituency:string', 'part_no:string', 'part_name:string', 'reference:string'], 'Generate printed voter card PDF from details + photo.', 'May return 202 pending.'],

  // Manual Callback Services (local desk, unaffected by PrimeAPI upstream sync)
  ['Insurance', 'vehicle-insurance-request', 'Vehicle Insurance Assistance', 'POST', 0, 'callback', ['vehicle_number:string*', 'mobile_number:string*', 'pan_number:string*', 'aadhaar_number:string*', 'vehicle_type:string*', 'insurance_type:string*', 'rc_document:file', 'owner_name:string', 'notes:string', 'terms_accepted:checkbox*'], "All vehicle types (2W: 3rd Party only; Car & others: all plans). We'll contact within an hour.", "We'll contact you within an hour with policy quote & payment options.", 'manual_callback'],
  ['PUC', 'vehicle-puc-request', 'PUC Certificate (OTP Assisted)', 'POST', 0, 'callback', ['vehicle_number:string*', 'mobile_number:string*', 'fuel_type:string*', 'owner_name:string', 'vehicle_photo:file', 'terms_accepted:checkbox*'], "Pollution Under Control certificate. We'll contact within an hour for OTP.", "We'll contact you within an hour on your mobile for OTP verification.", 'manual_callback'],
  ['Challan', 'traffic-rto-challan', 'Traffic / RTO Challan', 'POST', 0, 'callback', ['vehicle_number:string*', 'mobile_number:string*'], "Submit vehicle number & mobile number. We'll share challan price proof — pay from wallet & download your challan PDF.", "Request starts pending at ₹0. Our team will upload price proof, state(s), challan amount & service charge. After payment, download your final challan PDF.", 'manual_callback'],
];

/** @type {ReadonlyArray<ServiceDef>} */
const SERVICES = Object.freeze(
  RAW_SERVICES.map(([catName, slug, name, method, wholesale, responseType, rawParams, shortDesc, notes, customFlow]) => {
    const categoryId = CATEGORY_NAME_TO_ID.get(catName) || 'driving-licence';
    const category = CATEGORY_MAP.get(categoryId);
    return Object.freeze({
      slug,
      categoryId,
      categoryName: category ? category.name : catName,
      name,
      shortDesc,
      method,
      wholesalePriceInr: Number(wholesale),
      defaultRetailPriceInr: defaultRetailPrice(slug, wholesale),
      responseType,
      params: Object.freeze(rawParams.map((rp) => parseParamSpec(rp, slug))),
      enabledByDefault: true,
      featured: FEATURED_SLUGS.has(slug),
      customFlow: customFlow || undefined,
      notes: notes || undefined,
    });
  })
);

/** @type {ReadonlyMap<string, ServiceDef>} */
const CATALOG_BY_SLUG = new Map(SERVICES.map((s) => [s.slug, s]));

module.exports = {
  SERVICE_CATEGORIES,
  SERVICES,
  CATALOG_BY_SLUG,
  CATEGORY_MAP,
  HOT_SERVICE_SLUGS,
  BIKE_VEHICLE_TYPES,
};
