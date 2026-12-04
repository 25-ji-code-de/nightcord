-- Public account profiles are populated only from verified SEKAI Pass userinfo.
CREATE TABLE social_profiles (
  id TEXT PRIMARY KEY,
  username_key TEXT NOT NULL,
  name_key TEXT NOT NULL,
  profile TEXT NOT NULL
);
CREATE INDEX social_profiles_username ON social_profiles(username_key);
CREATE TABLE friendships (
  low_id TEXT NOT NULL REFERENCES social_profiles(id),
  high_id TEXT NOT NULL REFERENCES social_profiles(id),
  request_id TEXT NOT NULL,
  initiator TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('pending','accepted','declined')),
  updated_at INTEGER NOT NULL,
  PRIMARY KEY(low_id, high_id),
  CHECK(low_id < high_id),
  CHECK(initiator = low_id OR initiator = high_id)
);
CREATE INDEX friendships_high ON friendships(high_id, low_id);
