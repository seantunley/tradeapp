"""The monthly flat-file arrives as CSV: it converts to exactly the rows the equivalent workbook does.
Synthetic rows only (the repo is public; never a vendor file)."""
import csv
from io import BytesIO

import openpyxl
import pytest

from scripts.import_kredo_flatfile import convert_workbook_to_specs, workbook_from_csv

HEADER = ["Id", "Make", "Model", "Variant", "RegYear", "MMCode", "NewListPrice", "FuelType", "ManualAuto", "BodyType",
          "NoOfDoors", "Drive", "Seats", "CubicCapacity", "Kilowatts", "NoCylinders", "VehicleType", "Deleted"]
ROWS = [  # as the workbook types them: ints, floats, None for an empty cell
    [1, "VOLKSWAGEN", "POLO", "POLO 1.0 TSI LIFE", 2024, 60012345, 350000, "P", "M", "H/B", 5, "FWD", 5, 999, 70, 3, "A", 0],
    [2, "TOYOTA", "HILUX", "HILUX 2.8 GD-6 D/C", 2023, 64012345, 650000.5, "D", "A", "D/C", None, "4X4", 5, 2755, 150, 4, "B", 0],
    [3, "CITROËN", "C3", "C3 1.2 FEEL", 2022, 11012345, 280000, "P", "M", "H/B", 5, "FWD", 5, 1199, 60, 3, "A", 0],
    [4, "SCANIA", "R500", "R500 6X4", 2024, 99012345, 2500000, "D", "M", "T/T", 2, "RWD", 2, 12700, 370, 6, "H", 0],
    [5, "TOYOTA", "HILUX", "HILUX 2.8 GD-6 D/C", 2023, 64099999, 1, "D", "A", "D/C", 4, "4X4", 5, 2755, 150, 4, "B", 0],
    [6, "FORD", "FIESTA", "FIESTA 1.4", 1999, 22012345, 99000, "P", "M", "H/B", 5, "FWD", 5, 1388, 66, 4, "A", 0],
]


def from_workbook(header=HEADER, rows=ROWS):
    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = "Final"
    for r in [header] + rows:
        ws.append(r)
    buf = BytesIO()
    wb.save(buf)
    return convert_workbook_to_specs(openpyxl.load_workbook(BytesIO(buf.getvalue()), read_only=True, data_only=True))


def to_csv(delimiter=",", decimal=".", header=HEADER, rows=ROWS) -> str:
    cell = lambda v: "" if v is None else str(v).replace(".", decimal) if isinstance(v, float) else str(v)
    return "\r\n".join(delimiter.join(cell(v) for v in r) for r in [header] + rows) + "\r\n"


@pytest.mark.parametrize("encoding,delimiter,decimal", [
    ("utf-8-sig", ",", "."),   # how the monthly file arrives
    ("utf-8", ",", "."),       # no BOM
    ("cp1252", ";", ","),      # a European-locale export: semicolons and decimal commas
])
def test_csv_converts_like_the_workbook(encoding, delimiter, decimal):
    data = to_csv(delimiter, decimal).encode(encoding)
    rows, stats = convert_workbook_to_specs(workbook_from_csv(data))
    expected, expected_stats = from_workbook()
    assert rows == expected and stats == expected_stats
    assert [r["make"] for r in rows] == ["Volkswagen", "Toyota", "Citroën"]  # truck, duplicate and 1999 skipped
    hilux = rows[1]
    assert hilux["doors"] is None and hilux["new_list_price_zar"] == 650000.5 and hilux["cc"] == 2755


def test_csv_empty_or_malformed_is_refused():
    for empty in (b"", b"\xef\xbb\xbf", b"\r\n\r\n"):
        with pytest.raises(ValueError, match="empty"):
            workbook_from_csv(empty)
    broken = to_csv() + '7,"VOLKSWAGEN"X,POLO\r\n'  # text after a closing quote
    with pytest.raises(csv.Error):
        convert_workbook_to_specs(workbook_from_csv(broken.encode()))


def test_csv_rows_are_read_as_the_converter_asks():
    """Streamed, not materialised: the sheet hands out one row at a time."""
    rows = workbook_from_csv(to_csv().encode())["Final"].iter_rows(values_only=True)
    assert next(rows)[:3] == ["Id", "Make", "Model"] and next(rows)[1] == "VOLKSWAGEN"
    assert not isinstance(rows, (list, tuple))


def test_csv_missing_column_is_named():
    header = [h for h in HEADER if h != "Kilowatts"]
    rows = [[v for h, v in zip(HEADER, r) if h != "Kilowatts"] for r in ROWS]
    with pytest.raises(ValueError, match="Kilowatts"):
        convert_workbook_to_specs(workbook_from_csv(to_csv(header=header, rows=rows).encode("utf-8")))
