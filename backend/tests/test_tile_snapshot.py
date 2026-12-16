from app.database.tile_snapshot import format_tiles


def test_format_tiles_sleep_and_heart():
    tiles = format_tiles(
        {
            "resting_heart_rate": {"value": 80, "unit": "bpm"},
            "sleep": {"value": 390, "unit": "minutes"},
            "steps": {"value": 4200, "unit": "steps"},
        }
    )
    assert tiles["heart"] == "80 bpm"
    assert tiles["sleep"] == "6h 30m"
    assert tiles["steps"] == "4200 steps"
    assert tiles["spo2"] is None
