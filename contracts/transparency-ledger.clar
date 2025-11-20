(define-constant ERR-NOT-AUTHORIZED u100)
(define-constant ERR-INVALID-EVENT-TYPE u101)
(define-constant ERR-INVALID-PAYLOAD-LENGTH u102)
(define-constant ERR-INVALID-CAMPAIGN-ID u103)
(define-constant ERR-EVENT-NOT-FOUND u104)
(define-constant ERR-INVALID-INDEX u105)

(define-constant MAX-EVENT-TYPE-LENGTH u32)
(define-constant MAX-PAYLOAD-LENGTH u256)
(define-constant MAX-EVENTS-PER-CAMPAIGN u10000)

(define-data-var next-event-id uint u0)

(define-map events
  uint
  {
    campaign-id: uint,
    event-type: (string-ascii MAX-EVENT-TYPE-LENGTH),
    actor: principal,
    payload: (buff MAX-PAYLOAD-LENGTH),
    block-height: uint,
    tx-id: (buff 32)
  }
)

(define-map events-by-campaign
  { campaign-id: uint, index: uint }
  uint
)

(define-map campaign-event-count uint uint)

(define-read-only (get-event (event-id uint))
  (map-get? events event-id)
)

(define-read-only (get-event-id-by-campaign-index (campaign-id uint) (index uint))
  (map-get? events-by-campaign { campaign-id: campaign-id, index: index })
)

(define-read-only (get-campaign-event-count (campaign-id uint))
  (default-to u0 (map-get? campaign-event-count campaign-id))
)

(define-private (validate-event-type (event-type (string-ascii MAX-EVENT-TYPE-LENGTH)))
  (if (and (> (len event-type) u0) (<= (len event-type) MAX-EVENT-TYPE-LENGTH))
      (ok true)
      (err ERR-INVALID-EVENT-TYPE))
)

(define-private (validate-payload (payload (buff MAX-PAYLOAD-LENGTH)))
  (ok (<= (len payload) MAX-PAYLOAD-LENGTH))
)

(define-private (validate-campaign-id (campaign-id uint))
  (if (>= campaign-id u0) (ok true) (err ERR-INVALID-CAMPAIGN-ID))
)

(define-public (log-event
    (campaign-id uint)
    (event-type (string-ascii MAX-EVENT-TYPE-LENGTH))
    (payload (buff MAX-PAYLOAD-LENGTH)))
  (let (
    (event-id (var-get next-event-id))
    (current-count (get-campaign-event-count campaign-id))
    (sender tx-sender)
  )
    (try! (validate-campaign-id campaign-id))
    (try! (validate-event-type event-type))
    (try! (validate-payload payload))
    (asserts! (<= current-count MAX-EVENTS-PER-CAMPAIGN) (err ERR-INVALID-INDEX))
    (map-insert events event-id
      {
        campaign-id: campaign-id,
        event-type: event-type,
        actor: sender,
        payload: payload,
        block-height: block-height,
        tx-id: tx-sender
      }
    )
    (map-set events-by-campaign
      { campaign-id: campaign-id, index: current-count }
      event-id
    )
    (map-set campaign-event-count campaign-id (+ current-count u1))
    (var-set next-event-id (+ event-id u1))
    (ok event-id)
  )
)

(define-public (log-event-authorized
    (campaign-id uint)
    (event-type (string-ascii MAX-EVENT-TYPE-LENGTH))
    (payload (buff MAX-PAYLOAD-LENGTH))
    (authorizer principal))
  (let (
    (event-id (var-get next-event-id))
    (current-count (get-campaign-event-count campaign-id))
  )
    (asserts! (is-eq tx-sender authorizer) ERR-NOT-AUTHORIZED)
    (try! (validate-campaign-id campaign-id))
    (try! (validate-event-type event-type))
    (try! (validate-payload payload))
    (map-insert events event-id
      {
        campaign-id: campaign-id,
        event-type: event-type,
        actor: authorizer,
        payload: payload,
        block-height: block-height,
        tx-id: tx-sender
      }
    )
    (map-set events-by-campaign
      { campaign-id: campaign-id, index: current-count }
      event-id
    )
    (map-set campaign-event-count campaign-id (+ current-count u1))
    (var-set next-event-id (+ event-id u1))
    (ok event-id)
  )
)

(define-read-only (get-events-in-range
    (campaign-id uint)
    (start-index uint)
    (limit uint))
  (let (
    (total (get-campaign-event-count campaign-id))
    (actual-limit (if (> (+ start-index limit) total) (- total start-index) limit))
  )
    (ok (fold (lambda (i acc)
                (let ((event-id (unwrap-panic (get-event-id-by-campaign-index campaign-id (+ start-index i)))))
                  (unwrap-panic (as-contract (contract-call? .transparency-ledger get-event event-id)))))
              (list u0 u1 u2 u3 u4 u5 u6 u7 u8 u9) ;; up to 10 events
              (list)))
  )
)

(define-read-only (search-events-by-type
    (campaign-id uint)
    (event-type (string-ascii MAX-EVENT-TYPE-LENGTH))
    (page-size uint))
  (ok (list))
)

(define-public (get-total-events)
  (ok (var-get next-event-id))
)