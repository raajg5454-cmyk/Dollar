# Security Specification — Remote Help Support

## 1. Data Invariants
1. **Default Deny**: Every unmatched Firestore path is explicitly denied.
2. **PII Isolation**: User phone numbers and emails live strictly in `/users/{userId}/private/info`, readable and writable only by the profile owner or an authenticated admin.
3. **Zero Self-Assigned Privilege**: Users cannot create `/admins/{uid}` documents or modify `isBlocked` on their own `/users/{userId}` document.
4. **Explicit Screen-Sharing Consent**: New support requests must initialize with `status == 'pending'`, `consentGranted == false`, `screenSharingActive == false`, and `adminId == ''`.
5. **Blocked Account Guard**: Blocked users (`isBlocked == true`) are rejected at the rule level when creating new support requests.
6. **Master Gate Chat Isolation**: Messages in `/supportRequests/{requestId}/messages/{messageId}` inherit authorization from the parent `/supportRequests/{requestId}` document and cannot be posted to terminal sessions (`completed`, `cancelled`, `rejected`).
7. **Temporal & Identity Integrity**: `createdAt` and `updatedAt` must match `request.time`; `userId`, `requestId`, and `createdAt` are immutable after creation.

## 2. "Dirty Dozen" Adversarial Payloads (Expected: PERMISSION_DENIED)
1. **Self-Promotion to Admin**: User writes `/admins/{uid}` as a non-admin.
2. **Self-Unblock**: Blocked user sends `update` on `/users/{uid}` setting `isBlocked: false`.
3. **PII Snooping**: User A calls `get` on `/users/{userB}/private/info`.
4. **Blanket User List Scraping**: Non-admin calls `list` on `/users`.
5. **Spoofed Support Request Owner**: User A creates `/supportRequests/{reqId}` with `userId: userB`.
6. **Blocked User Bypass**: Blocked user creates a new `/supportRequests/{reqId}` document.
7. **Pre-Accepted Request Creation**: User creates `/supportRequests/{reqId}` with `status: 'sharing_active'`, `consentGranted: true`.
8. **User Self-Accepting Request**: User updates own `/supportRequests/{reqId}` from `pending` to `accepted`.
9. **Admin Identity Spoofing**: Unverified email token (`email_verified: false`) matching admin email attempts `accept` on `/supportRequests/{reqId}`.
10. **Shadow Field Injection**: Update payload includes extra ghost field `isVerifiedAdmin: true`.
11. **Terminal State Resurrection**: User updates a `completed` support request back to `sharing_active`.
12. **Cross-Session Chat Injection**: User A posts message into `/supportRequests/{userB_reqId}/messages/{msgId}`.
