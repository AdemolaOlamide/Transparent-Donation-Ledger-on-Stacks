(define-constant ERR-LOCK-FAILED u400)
(define-constant ERR-RELEASE-UNAUTHORIZED u401)
(define-constant ERR-INSUFFICIENT-FUNDS u402)
(define-constant ERR-ESCROW-NOT-FOUND u403)
(define-constant ERR-INVALID-AMOUNT u404)
(define-constant ERR-INVALID-CAMPAIGN u405)
(define-constant ERR-ESCROW-EXPIRED u406)
(define-constant ERR-NOT-OWNER u407)
(define-constant ERR-ALREADY-RELEASED u408)
(define-constant ERR-INVALID-TIMEOUT u409)
(define-constant ERR-REFUND-UNAUTHORIZED u410)
(define-constant ERR-INVALID-DONOR u411)
(define-constant ERR-TRANSFER-FAILED u412)
(define-constant ERR-AUDIT-FAILED u413)
(define-constant ERR-INVALID-APPROVER u414)
(define-constant ERR-ESCROW-ACTIVE u415)
(define-constant ERR-INVALID-STATUS u416)
(define-constant ERR-MAX-ESCROWS-EXCEEDED u417)
(define-constant ERR-INVALID-CURRENCY u418)
(define-constant ERR-AUTHORITY-NOT-SET u419)
(define-constant ERR-INVALID-GRACE-PERIOD u420)

(define-data-var next-escrow-id uint u0)
(define-data-var max-escrows uint u10000)
(define-data-var authority-contract (optional principal) none)
(define-data-var transfer-fee uint u100)
(define-data-var escrow-timeout uint u1440)

(define-map escrows
  uint
  {
    campaign-id: uint,
    donor: principal,
    locked-amount: uint,
    released-amount: uint,
    timestamp: uint,
    timeout-block: uint,
    status: (string-ascii 20),
    currency: (string-ascii 10),
    grace-period: uint
  }
)

(define-map campaign-escrows uint (list 100 uint))

(define-map escrow-audits uint { auditor: principal, audit-time: uint, approved: bool })

(define-read-only (get-escrow (id uint))
  (map-get? escrows id)
)

(define-read-only (get-campaign-escrows (campaign-id uint))
  (map-get? campaign-escrows campaign-id)
)

(define-read-only (get-escrow-audit (id uint))
  (map-get? escrow-audits id)
)

(define-private (validate-amount (amount uint))
  (if (> amount u0)
    (ok true)
    (err ERR-INVALID-AMOUNT))
)

(define-private (validate-campaign (campaign-id uint))
  (match (contract-call? .campaign-factory get-campaign campaign-id)
    some-campaign (ok true)
    (err ERR-INVALID-CAMPAIGN))
)

(define-private (validate-timeout (timeout uint))
  (if (> timeout u0)
    (ok true)
    (err ERR-INVALID-TIMEOUT))
)

(define-private (validate-currency (cur (string-ascii 10)))
  (if (or (is-eq cur "STX") (is-eq cur "sBTC"))
    (ok true)
    (err ERR-INVALID-CURRENCY))
)

(define-private (validate-grace-period (period uint))
  (if (<= period u100)
    (ok true)
    (err ERR-INVALID-GRACE-PERIOD))
)

(define-private (validate-donor (donor principal))
  (if (contract-call? .donor-registry is-donor-verified donor)
    (ok true)
    (err ERR-INVALID-DONOR))
)

(define-private (validate-approver (approver principal) (campaign-id uint))
  (let ((campaign (unwrap! (contract-call? .campaign-factory get-campaign campaign-id) (err ERR-INVALID-CAMPAIGN))))
    (if (or (is-eq approver (get owner campaign)) (contract-call? .auditor is-authorized approver))
      (ok true)
      (err ERR-INVALID-APPROVER)))
)

(define-public (set-authority-contract (contract-principal principal))
  (begin
    (asserts! (is-none (var-get authority-contract)) (err ERR-AUTHORITY-NOT-SET))
    (var-set authority-contract (some contract-principal))
    (ok true)
  )
)

(define-public (set-transfer-fee (new-fee uint))
  (begin
    (asserts! (is-some (var-get authority-contract)) (err ERR-AUTHORITY-NOT-SET))
    (asserts! (is-eq tx-sender (unwrap! (var-get authority-contract) (err ERR-NOT-OWNER)))
      (err ERR-NOT-AUTHORIZED))
    (var-set transfer-fee new-fee)
    (ok true)
  )
)

(define-public (set-escrow-timeout (new-timeout uint))
  (begin
    (asserts! (is-some (var-get authority-contract)) (err ERR-AUTHORITY-NOT-SET))
    (asserts! (is-eq tx-sender (unwrap! (var-get authority-contract) (err ERR-NOT-OWNER)))
      (err ERR-NOT-AUTHORIZED))
    (try! (validate-timeout new-timeout))
    (var-set escrow-timeout new-timeout)
    (ok true)
  )
)

(define-public (lock-funds
  (campaign-id uint)
  (amount uint)
  (currency (string-ascii 10))
  (grace-period uint)
)
  (let (
      (id (var-get next-escrow-id))
      (donor tx-sender)
      (timeout (+ block-height (var-get escrow-timeout)))
    )
    (try! (validate-amount amount))
    (try! (validate-campaign campaign-id))
    (try! (validate-donor donor))
    (try! (validate-currency currency))
    (try! (validate-grace-period grace-period))
    (asserts! (< id (var-get max-escrows)) (err ERR-MAX-ESCROWS-EXCEEDED))
    (if (is-eq currency "STX")
      (try! (stx-transfer? amount tx-sender (as-contract tx-sender)))
      (try! (as-contract (contract-call? .sbtc transfer amount tx-sender (as-contract tx-sender) none))))
    (map-set escrows id
      {
        campaign-id: campaign-id,
        donor: donor,
        locked-amount: amount,
        released-amount: u0,
        timestamp: block-height,
        timeout-block: timeout,
        status: "locked",
        currency: currency,
        grace-period: grace-period
      }
    )
    (map-set campaign-escrows campaign-id
      (unwrap! (as-some (append (default-to (list) (map-get? campaign-escrows campaign-id)) id)) (err ERR-LOCK-FAILED)))
    (var-set next-escrow-id (+ id u1))
    (try! (contract-call? .transparency-ledger log-event "lock-funds" (concat (concat "escrow-id: " (to-string id)) (concat ", amount: " (to-string amount)))))
    (ok id)
  )
)

(define-public (release-funds
  (escrow-id uint)
  (amount uint)
)
  (let (
      (escrow (unwrap! (map-get? escrows escrow-id) (err ERR-ESCROW-NOT-FOUND)))
      (approver tx-sender)
      (campaign-id (get campaign-id escrow))
      (owner (get owner (unwrap! (contract-call? .campaign-factory get-campaign campaign-id) (err ERR-INVALID-CAMPAIGN))))
      (remaining (- (get locked-amount escrow) (get released-amount escrow)))
    )
    (try! (validate-amount amount))
    (try! (validate-approver approver campaign-id))
    (asserts! (is-eq (get status escrow) "locked") (err ERR-INVALID-STATUS))
    (asserts! (<= amount remaining) (err ERR-INSUFFICIENT-FUNDS))
    (asserts! (< block-height (+ (get timeout-block escrow) (get grace-period escrow))) (err ERR-ESCROW-EXPIRED))
    (if (is-eq (get currency escrow) "STX")
      (try! (as-contract (stx-transfer? amount tx-sender owner)))
      (try! (as-contract (contract-call? .sbtc transfer amount tx-sender owner none))))
    (try! (as-contract (stx-transfer? (var-get transfer-fee) tx-sender (unwrap! (var-get authority-contract) (err ERR-AUTHORITY-NOT-SET)))))
    (map-set escrows escrow-id
      (merge escrow { released-amount: (+ (get released-amount escrow) amount) }))
    (if (is-eq (+ (get released-amount escrow) amount) (get locked-amount escrow))
      (map-set escrows escrow-id (merge escrow { status: "released" }))
      false)
    (try! (contract-call? .transparency-ledger log-event "release-funds" (concat (concat "escrow-id: " (to-string escrow-id)) (concat ", amount: " (to-string amount)))))
    (ok amount)
  )
)

(define-public (refund-funds (escrow-id uint))
  (let (
      (escrow (unwrap! (map-get? escrows escrow-id) (err ERR-ESCROW-NOT-FOUND)))
      (remaining (- (get locked-amount escrow) (get released-amount escrow)))
    )
    (asserts! (or (is-eq tx-sender (get donor escrow)) (contract-call? .auditor is-authorized tx-sender)) (err ERR-REFUND-UNAUTHORIZED))
    (asserts! (is-eq (get status escrow) "locked") (err ERR-INVALID-STATUS))
    (asserts! (>= block-height (+ (get timeout-block escrow) (get grace-period escrow))) (err ERR-ESCROW-ACTIVE))
    (if (is-eq (get currency escrow) "STX")
      (try! (as-contract (stx-transfer? remaining tx-sender (get donor escrow))))
      (try! (as-contract (contract-call? .sbtc transfer remaining tx-sender (get donor escrow) none))))
    (map-set escrows escrow-id (merge escrow { status: "refunded", released-amount: (get locked-amount escrow) }))
    (try! (contract-call? .transparency-ledger log-event "refund-funds" (concat "escrow-id: " (to-string escrow-id))))
    (ok remaining)
  )
)

(define-public (audit-escrow (escrow-id uint) (approved bool))
  (let (
      (escrow (unwrap! (map-get? escrows escrow-id) (err ERR-ESCROW-NOT-FOUND)))
    )
    (asserts! (contract-call? .auditor is-authorized tx-sender) (err ERR-NOT-AUTHORIZED))
    (asserts! (is-eq (get status escrow) "locked") (err ERR-INVALID-STATUS))
    (map-set escrow-audits escrow-id
      { auditor: tx-sender, audit-time: block-height, approved: approved })
    (if (not approved)
      (map-set escrows escrow-id (merge escrow { status: "audited-failed" }))
      false)
    (try! (contract-call? .transparency-ledger log-event "audit-escrow" (concat (concat "escrow-id: " (to-string escrow-id)) (concat ", approved: " (if approved "true" "false")))))
    (ok approved)
  )
)

(define-public (get-total-locked (campaign-id uint))
  (fold + (map (lambda (id) (get locked-amount (default-to { locked-amount: u0 } (map-get? escrows id)))) (default-to (list) (map-get? campaign-escrows campaign-id))) u0)
)

(define-public (get-total-released (campaign-id uint))
  (fold + (map (lambda (id) (get released-amount (default-to { released-amount: u0 } (map-get? escrows id)))) (default-to (list) (map-get? campaign-escrows campaign-id))) u0)
)