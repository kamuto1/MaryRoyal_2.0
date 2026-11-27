# Mary Royal School - Data Retention and Disposal Policy
**In Compliance with the Kenya Data Protection Act, 2019**

## 1. Purpose
This policy sets out the mandatory timeframes and procedures for retaining and disposing of personal, operational, and financial data in the New Mary Royal School System.

## 2. Retention Schedules

| Category | Specific Records | Retention Period | Disposal Method |
|---|---|---|---|
| **Learner Academic Records** | Official transcripts, term reports, national examination records, admission register | 10 years after graduation / transfer | Archived in cold storage, then cryptographically purged |
| **Learner Daily Records** | Daily class attendance registers, routine homework tracking | 3 years following the academic year | Automated permanent deletion |
| **Learner Health & Medical** | Allergy notes, emergency contacts, medical notices | Until 1 year post-graduation | Secure shredding of physical forms; permanent database deletion |
| **Financial Records** | Fee payment records, receipts, fee structures, bank slips | 7 years (statutory requirement under Kenya tax & accounting laws) | Audit clearance required before purge |
| **Staff & Payroll Records** | Employment contracts, salary slips, statutory deductions (KRA, NSSF, SHA) | 7 years post-termination of employment | Secure electronic sanitization |
| **Staff Leave & Attendance** | Annual leave applications, medical leave certificates | 3 years | Database deletion |
| **Curriculum & Teaching** | Schemes of work, lesson plans, Records of Work | 5 years | Periodic archive |
| **Complaints & Correspondence** | Parent/learner complaints and resolutions | 5 years | Database deletion |
| **Anonymous Feedback** | Suggestions and concerns | 1 year after review | Hard delete |
| **System Audit Logs** | Developer action logs, access logs, security events | 5 years | Immutable append-only log archive |
| **Session Data** | Login sessions | 30 days | Automated purge via `connect-pg-simple` |

## 3. Storage and Backups Retention
- Daily automated PostgreSQL database dumps are retained for **30 days**.
- Weekly snapshot backups are retained for **12 weeks**.
- Monthly archival backups are retained for **2 years**.
- All backups must be encrypted at rest using AES-256.

## 4. Disposal Protocol
- Electronic data scheduled for disposal is irreversibly overwritten or dropped using standard database purge routines.
- Backup media containing expired personal data is securely wiped according to DoD 5220.22-M guidelines.
