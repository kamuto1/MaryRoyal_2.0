CREATE TABLE grade_fee_schedules (
  grade INTEGER NOT NULL CHECK (grade BETWEEN 1 AND 9),
  year INTEGER NOT NULL CHECK (year BETWEEN 2000 AND 2100),
  fee_items JSONB NOT NULL DEFAULT '[]'::jsonb,
  uniform_items JSONB NOT NULL DEFAULT '[]'::jsonb,
  new_learner_fees JSONB NOT NULL DEFAULT '[]'::jsonb,
  optional_items JSONB NOT NULL DEFAULT '[]'::jsonb,
  payment_methods JSONB NOT NULL DEFAULT '[]'::jsonb,
  payment_note TEXT NOT NULL DEFAULT '',
  payment_phone TEXT NOT NULL DEFAULT '',
  requirements JSONB NOT NULL DEFAULT '[]'::jsonb,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
  updated_by UUID REFERENCES profiles(id),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (grade, year)
);

ALTER TABLE grade_fee_schedules ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE ON grade_fee_schedules TO mrs_app;

CREATE POLICY grade_fee_schedules_read ON grade_fee_schedules
  FOR SELECT TO mrs_app USING (TRUE);

CREATE POLICY grade_fee_schedules_insert ON grade_fee_schedules
  FOR INSERT TO mrs_app
  WITH CHECK (app_user_role() IN ('director', 'head_teacher'));

CREATE POLICY grade_fee_schedules_update ON grade_fee_schedules
  FOR UPDATE TO mrs_app
  USING (app_user_role() IN ('director', 'head_teacher'))
  WITH CHECK (app_user_role() IN ('director', 'head_teacher'));

INSERT INTO grade_fee_schedules (
  grade, year, fee_items, uniform_items, new_learner_fees, optional_items,
  payment_methods, payment_note, payment_phone, requirements
) VALUES (
  3,
  2027,
  '[
    {"label":"SCHOOL FEE","term1":4000,"term2":4000,"term3":3700,"condition":"TERMLY"},
    {"label":"LUNCH","term1":3200,"term2":3200,"term3":3000,"condition":"TERMLY"},
    {"label":"DIARY","term1":300,"term2":0,"term3":0,"condition":"YEARLY"},
    {"label":"REPORT BOOK","term1":250,"term2":0,"term3":0,"condition":"YEARLY"},
    {"label":"DEVELOPMENT FEE","term1":500,"term2":500,"term3":0,"condition":"YEARLY"},
    {"label":"ACTIVITY FEE","term1":1000,"term2":0,"term3":0,"condition":"YEARLY"},
    {"label":"ASSESMENT","term1":200,"term2":200,"term3":200,"condition":"TERMLY"},
    {"label":"AGM","term1":0,"term2":700,"term3":0,"condition":"YEARLY"}
  ]'::jsonb,
  '[
    {"label":"Skirt/Blouse","amount":1500},
    {"label":"Wind breakers","amount":1000},
    {"label":"Long sleeved sweater","amount":1000},
    {"label":"Short/ shirt/tie","amount":1500},
    {"label":"Short/t-shirt","amount":1500},
    {"label":"Tracksuit","amount":2500},
    {"label":"A pair of socks","amount":250},
    {"label":"t-shirt bloomer/wrapper","amount":1500},
    {"label":"Jumper wood","amount":2000}
  ]'::jsonb,
  '[
    {"label":"ADMISSIN FEE","amount":2000},
    {"label":"CAUTION FEE","amount":3000}
  ]'::jsonb,
  '[{"label":"SWIMMING","amount":300,"frequency":"PER MONTH"}]'::jsonb,
  '[
    {"paybill":"272492","account":"119888","active":true},
    {"paybill":"522533","account":"8106129","active":true}
  ]'::jsonb,
  'PROOF OF PAYMENT IS REQUIRED. FORWARD PAYMENT MESSAGE TO :',
  '0718216374',
  '[
    {"category":"Textbooks","item":"English activities","specification":"Spotlight English activities","publisher":"Spotlight","quantity":"","unit":"","term":"","required":true},
    {"category":"Textbooks","item":"Mathematical activities","specification":"Mathematics","publisher":"MENTOR","quantity":"","unit":"","term":"","required":true},
    {"category":"Textbooks","item":"Kiswahili","specification":"Kielekezi cha Kiswahili","publisher":"Mentor","quantity":"","unit":"","term":"","required":true},
    {"category":"Textbooks","item":"Environmental activities","specification":"Mentor environmental","publisher":"Mentor","quantity":"","unit":"","term":"","required":true},
    {"category":"Textbooks","item":"Religious education activities","specification":"Spotlight CRE","publisher":"Spotlight","quantity":"","unit":"","term":"","required":true},
    {"category":"Textbooks","item":"Creative activities","specification":"Mentor creative","publisher":"Mentor","quantity":"","unit":"","term":"","required":true},
    {"category":"Reading","item":"encyclopedia","specification":"Queenex","publisher":"","quantity":"","unit":"","term":"","required":true},
    {"category":"Reading","item":"Story books - English","specification":"Any two in English","publisher":"","quantity":"2","unit":"books","term":"","required":true},
    {"category":"Reading","item":"Story books - Kiswahili","specification":"Any two in Kiswahili","publisher":"","quantity":"2","unit":"books","term":"","required":true},
    {"category":"Reading","item":"readers","specification":"Longhorn and oxford readers","publisher":"Longhorn, Oxford","quantity":"","unit":"","term":"","required":true},
    {"category":"Stationery","item":"Ream of photocopying paper","specification":"(STRICTLY A1 TYPE)","publisher":"","quantity":"1","unit":"ream","term":"","required":true},
    {"category":"Stationery","item":"A4 squared ruled exercise books - 96pgs","specification":"","publisher":"","quantity":"2","unit":"books","term":"","required":true},
    {"category":"Stationery","item":"A4 single ruled exercise book - 96pgs","specification":"","publisher":"","quantity":"12","unit":"books","term":"","required":true},
    {"category":"Stationery","item":"Spring file","specification":"","publisher":"","quantity":"1","unit":"pc","term":"","required":true},
    {"category":"Stationery","item":"Pencil sharpener metal","specification":"","publisher":"","quantity":"2","unit":"pc","term":"","required":true},
    {"category":"Stationery","item":"Pelican triangular pencil HB","specification":"","publisher":"","quantity":"3","unit":"pkts","term":"","required":true},
    {"category":"Stationery","item":"BR8O pelican rubber","specification":"","publisher":"","quantity":"6","unit":"pcs","term":"","required":true},
    {"category":"Stationery","item":"HACO 30cm ruler","specification":"","publisher":"","quantity":"1","unit":"pc","term":"","required":true},
    {"category":"Art","item":"Color pencil - Faber castell","specification":"","publisher":"","quantity":"2","unit":"pkts","term":"","required":true},
    {"category":"Art","item":"Pelikan pritt glue","specification":"","publisher":"","quantity":"","unit":"","term":"","required":true},
    {"category":"Art","item":"Water paint Marie watercolor","specification":"","publisher":"","quantity":"1","unit":"set","term":"","required":true},
    {"category":"Art","item":"Paint brush size 10 flat tip","specification":"","publisher":"","quantity":"","unit":"","term":"","required":true},
    {"category":"Art","item":"Luminous Manilla paper A1 size","specification":"","publisher":"","quantity":"3","unit":"pcs","term":"","required":true},
    {"category":"Classroom","item":"Whiteboard Marker pens","specification":"red, green, blue, black","publisher":"","quantity":"4","unit":"pcs","term":"","required":true},
    {"category":"Hygiene","item":"rolls of tissue","specification":"","publisher":"","quantity":"4","unit":"rolls","term":"termly","required":true},
    {"category":"Art","item":"A4 size drawing book","specification":"","publisher":"","quantity":"","unit":"","term":"","required":true},
    {"category":"Classroom","item":"whiteboard ink","specification":"","publisher":"","quantity":"1","unit":"dozen","term":"","required":true}
  ]'::jsonb
)
ON CONFLICT (grade, year) DO NOTHING;
