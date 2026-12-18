from datetime import date, datetime, time

from app import dateparse as dp

NOW = datetime(2026, 12, 16, 10, 0)  # miércoles


def w(text):
    return dp.parse_when(text, NOW)


def test_hoy_hora():
    r = w("hoy 21:00 cena")
    assert (r.date, r.time, r.rest) == (date(2026, 12, 16), time(21, 0), "cena")


def test_manana_hs():
    r = w("mañana 9hs dentista")
    assert (r.date, r.time, r.rest) == (date(2026, 12, 17), time(9, 0), "dentista")


def test_pasado_manana():
    assert w("pasado mañana algo").date == date(2026, 12, 18)


def test_weekday_y_a_las():
    r = w("el viernes a las 20:30 cine")
    assert (r.date, r.time, r.rest) == (date(2026, 12, 18), time(20, 30), "cine")


def test_mismo_dia_semana_es_la_proxima():
    assert w("miércoles algo").date == date(2026, 12, 23)


def test_fecha_dd_mm_pasada_va_al_anio_siguiente():
    assert w("10/03 cumple").date == date(2027, 3, 10)
    assert w("20/12 cumple").date == date(2026, 12, 20)
    assert w("05/01/2028 x").date == date(2028, 1, 5)


def test_el_15_y_el_3():
    assert w("el 20 algo").date == date(2026, 12, 20)
    assert w("el 3 algo").date == date(2027, 1, 3)


def test_relativos():
    r = w("en 2h sacar ropa")
    assert (r.date, r.time, r.rest) == (date(2026, 12, 16), time(12, 0), "sacar ropa")
    assert w("30m horno").time == time(10, 30)
    assert w("en 1h30m x").time == time(11, 30)


def test_sin_fecha():
    r = w("comprar pilas")
    assert r.date is None and r.time is None and r.rest == "comprar pilas"


def test_texto_con_numero_no_es_hora():
    r = w("llamar a 3 amigos")
    assert r.rest == "llamar a 3 amigos" and r.time is None


def test_alert_y_owner():
    mins, explicit, rest = dp.extract_alert("cena !2h con Juli")
    assert (mins, explicit, rest) == (120, True, "cena con Juli")
    assert dp.extract_alert("x !no")[:2] == (None, True)
    assert dp.extract_alert("x !1d")[0] == 1440
    owner, rest = dp.extract_owner("@ambos limpiar")
    assert owner == "ambos" and rest == "limpiar"


def test_items():
    assert dp.parse_items("leche x2, pan\n  yerba ; detergente x 1L") == [
        ("Leche", "2"), ("Pan", ""), ("Yerba", ""), ("Detergente", "1L")]
