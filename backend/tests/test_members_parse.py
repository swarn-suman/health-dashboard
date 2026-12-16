from app.security.members import EMAIL_RE


def test_email_pattern_accepts_gmail():
    assert EMAIL_RE.match("saurabhbackup176@gmail.com")
    assert EMAIL_RE.match("saket.suman96@gmail.com")
    assert not EMAIL_RE.match("not-an-email")
