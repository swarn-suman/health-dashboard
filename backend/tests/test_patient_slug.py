from app.api.patients import _slug


def test_slug_is_stable_shape():
    value = _slug("Saurabh Suman")
    assert value.startswith("saurabh-suman-")
    assert len(value.split("-")[-1]) == 6


def test_slug_handles_emptyish():
    value = _slug("@@@")
    assert value.startswith("member-")
