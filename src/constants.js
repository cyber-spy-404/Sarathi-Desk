'use strict';

// Exact 33 States/UTs accepted by PrimeAPI's /public/api/v1/ll-exam-pass endpoint.
const PRIMEAPI_STATES = Object.freeze([
  'Andhra Pradesh',
  'Arunachal Pradesh',
  'Assam',
  'Bihar',
  'Chandigarh',
  'Chhattisgarh',
  'Delhi',
  'Goa',
  'Gujarat',
  'Haryana',
  'Himachal Pradesh',
  'Jammu and Kashmir',
  'Jharkhand',
  'Karnataka',
  'Kerala',
  'Ladakh',
  'Madhya Pradesh',
  'Maharashtra',
  'Manipur',
  'Meghalaya',
  'Mizoram',
  'Nagaland',
  'Odisha',
  'Puducherry',
  'Punjab',
  'Rajasthan',
  'Sikkim',
  'Tamil Nadu',
  'Telangana',
  'Tripura',
  'Uttar Pradesh',
  'Uttarakhand',
  'West Bengal',
]);

const PRIMEAPI_STATES_SET = new Set(PRIMEAPI_STATES);

const ORDER_STATUS = Object.freeze({
  AWAITING_PAYMENT: 'AWAITING_PAYMENT',
  PAYMENT_SUBMITTED: 'PAYMENT_SUBMITTED',
  PAYMENT_REJECTED: 'PAYMENT_REJECTED',
  SUBMITTING: 'SUBMITTING',
  SUBMISSION_FAILED: 'SUBMISSION_FAILED',
  PENDING: 'PENDING',
  PROCESSING: 'PROCESSING',
  COMPLETED: 'COMPLETED',
  REJECTED: 'REJECTED',
  CANCELLED: 'CANCELLED',
});

const PAYMENT_STATUS = Object.freeze({
  UNPAID: 'UNPAID',
  SUBMITTED: 'SUBMITTED',
  VERIFIED: 'VERIFIED',
  REJECTED: 'REJECTED',
  REFUNDED: 'REFUNDED',
});

const RESET_STATUS = Object.freeze({
  AWAITING_PAYMENT: 'AWAITING_PAYMENT',
  PAYMENT_SUBMITTED: 'PAYMENT_SUBMITTED',
  PAYMENT_REJECTED: 'PAYMENT_REJECTED',
  SUBMITTING: 'SUBMITTING',
  SUBMISSION_FAILED: 'SUBMISSION_FAILED',
  SENT: 'SENT',
  REJECTED: 'REJECTED',
});

const ACTIVE_PRIMEAPI_STATUSES = Object.freeze([
  ORDER_STATUS.PENDING,
  ORDER_STATUS.PROCESSING,
]);

const TERMINAL_ORDER_STATUSES = Object.freeze([
  ORDER_STATUS.COMPLETED,
  ORDER_STATUS.REJECTED,
  ORDER_STATUS.PAYMENT_REJECTED,
  ORDER_STATUS.CANCELLED,
]);

const ALLOWED_SCREENSHOT_MIME_TYPES = Object.freeze([
  'image/jpeg',
  'image/png',
  'application/pdf',
]);

const PHOTO_MIN_BYTES = 2048;
const PHOTO_MAX_BYTES = 5 * 1024 * 1024; // 5 MB PrimeAPI hard limit

module.exports = {
  PRIMEAPI_STATES,
  PRIMEAPI_STATES_SET,
  ORDER_STATUS,
  PAYMENT_STATUS,
  RESET_STATUS,
  ACTIVE_PRIMEAPI_STATUSES,
  TERMINAL_ORDER_STATUSES,
  ALLOWED_SCREENSHOT_MIME_TYPES,
  PHOTO_MIN_BYTES,
  PHOTO_MAX_BYTES,
};
