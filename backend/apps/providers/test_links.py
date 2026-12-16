"""Hospital ↔ pharmacy / lab connections (owner request 2026-12-01, phase 1)."""

import pytest
from django.contrib.auth import get_user_model
from django.db import IntegrityError, transaction
from rest_framework.test import APIClient

from apps.hospitals.models import Hospital
from apps.notifications.models import Notification
from apps.staff.models import HospitalAdmin

from .models import HospitalLink, Provider, ProviderAccount

User = get_user_model()


def client_for(user):
    c = APIClient()
    c.force_authenticate(user)
    return c


def make_hospital(name, approved=True):
    h = Hospital.objects.create(name=name, city="Chennai", is_approved=approved, source="account")
    u = User.objects.create_user(f"{name.split()[0].lower()}@h.com", "pw", role="hospital", first_name=name)
    HospitalAdmin.objects.create(user=u, hospital=h)
    return h, u


def make_provider(kind, name, approved=True):
    p = Provider.objects.create(kind=kind, name=name, city="Chennai", email=f"{name.split()[0].lower()}@p.com", is_approved=approved)
    u = User.objects.create_user(p.email, "pw", role=kind, first_name=name)
    ProviderAccount.objects.create(user=u, provider=p)
    return p, u


@pytest.fixture
def world():
    h, hu = make_hospital("ABC Hospital")
    shop, su = make_provider("pharmacy", "Lake Pharmacy")
    lab, lu = make_provider("lab", "City Diagnostics")
    return {"h": h, "hosp": client_for(hu), "hu": hu, "shop": shop, "su": su, "pharm": client_for(su), "lab": lab, "lu": lu,
            "labc": client_for(lu)}


HOSP = "/api/hospital-admin/provider-links/"
PROV = "/api/provider/hospital-links/"


@pytest.mark.django_db
def test_a_hospital_invites_a_pharmacy_and_it_accepts(world, django_capture_on_commit_callbacks):
    w = world
    found = w["hosp"].get(f"{HOSP}directory/?kind=pharmacy&q=lake").json()
    assert [(x["name"], x["link_status"]) for x in found] == [("Lake Pharmacy", None)]
    with django_capture_on_commit_callbacks(execute=True):
        r = w["hosp"].post(HOSP, {"provider": w["shop"].id, "message": "We'd like to work together"}, format="json")
    assert r.status_code == 201, r.json()
    link = r.json()
    assert link["status"] == "pending" and link["requested_by"] == "hospital" and link["can_cancel"] and not link["can_answer"]
    assert Notification.objects.filter(user=w["su"], kind="hospital_link_request", link="/pharmacy/hospitals").exists()
    # Not twice; the directory shows it waiting.
    assert w["hosp"].post(HOSP, {"provider": w["shop"].id}, format="json").status_code == 400
    assert w["hosp"].get(f"{HOSP}directory/?kind=pharmacy").json()[0]["link_status"] == "pending"
    # The asker can't answer its own request; the pharmacy can.
    assert w["hosp"].post(f"{HOSP}{link['id']}/accept/").status_code == 400
    seen = w["pharm"].get(PROV).json()
    assert [(x["hospital"]["name"], x["incoming"], x["can_answer"]) for x in seen] == [("ABC Hospital", True, True)]
    with django_capture_on_commit_callbacks(execute=True):
        r = w["pharm"].post(f"{PROV}{link['id']}/accept/")
    assert r.status_code == 200 and r.json()["status"] == "connected"
    assert Notification.objects.filter(user=w["hu"], kind="hospital_link_accepted", link=f"/admin/connect-pharmacy/{link['id']}").exists()  # its own page (2026-12-16)
    # The hospital's lists are by kind: a lab page doesn't show the pharmacy.
    assert [x["provider"]["name"] for x in w["hosp"].get(f"{HOSP}?kind=pharmacy").json()] == ["Lake Pharmacy"]
    assert w["hosp"].get(f"{HOSP}?kind=lab").json() == []
    # "Belongs to" (Provider.hospital) is a separate thing and stays untouched.
    w["shop"].refresh_from_db()
    assert w["shop"].hospital_id is None

    # Either side disconnects, with a reason; the other side is told; then they can connect again.
    assert w["pharm"].post(f"{PROV}{link['id']}/disconnect/", {"reason": ""}, format="json").status_code == 400
    with django_capture_on_commit_callbacks(execute=True):
        r = w["pharm"].post(f"{PROV}{link['id']}/disconnect/", {"reason": "Closing this branch"}, format="json")
    assert r.json()["status"] == "disconnected" and r.json()["ended_by"] == "provider"
    assert Notification.objects.filter(user=w["hu"], kind="hospital_link_ended", message__contains="Closing this branch").exists()
    assert w["hosp"].post(HOSP, {"provider": w["shop"].id}, format="json").status_code == 201


@pytest.mark.django_db
def test_a_lab_asks_a_hospital_which_declines_with_a_note(world, django_capture_on_commit_callbacks):
    w = world
    assert [x["name"] for x in w["labc"].get(f"{PROV}directory/?q=abc").json()] == ["ABC Hospital"]
    with django_capture_on_commit_callbacks(execute=True):
        link = w["labc"].post(PROV, {"hospital": w["h"].id}, format="json").json()
    assert Notification.objects.filter(user=w["hu"], kind="hospital_link_request", link="/admin/connect-labs").exists()
    assert w["hosp"].post(f"{HOSP}{link['id']}/decline/", {"note": ""}, format="json").status_code == 400
    with django_capture_on_commit_callbacks(execute=True):
        r = w["hosp"].post(f"{HOSP}{link['id']}/decline/", {"note": "We have our own lab"}, format="json")
    assert r.json()["status"] == "declined" and r.json()["decision_note"] == "We have our own lab"
    assert Notification.objects.filter(user=w["lu"], kind="hospital_link_declined").exists()
    # Answered once only; a new request may follow, and the asker may withdraw it while it waits.
    assert w["hosp"].post(f"{HOSP}{link['id']}/accept/").status_code == 400
    again = w["labc"].post(PROV, {"hospital": w["h"].id}, format="json").json()
    assert w["hosp"].post(f"{HOSP}{again['id']}/cancel/").status_code == 400  # not theirs to withdraw
    assert w["labc"].post(f"{PROV}{again['id']}/cancel/").json()["status"] == "cancelled"


@pytest.mark.django_db
def test_any_signed_up_business_and_only_connected_hospitals_and_only_their_own_links(world):
    w = world
    hidden_shop, _ = make_provider("pharmacy", "Hidden Pharmacy", approved=False)
    _, hidden_hu = make_hospital("Unlisted Hospital", approved=False)
    # A pharmacy or lab not approved by MediConnect may still connect (owner decision 2026-12-04), both ways.
    assert [x["name"] for x in w["hosp"].get(f"{HOSP}directory/?kind=pharmacy&q=hidden").json()] == ["Hidden Pharmacy"]
    assert w["hosp"].post(HOSP, {"provider": hidden_shop.id}, format="json").status_code == 201
    hidden_lab, hidden_lu = make_provider("lab", "Quiet Lab", approved=False)
    assert client_for(hidden_lu).post(PROV, {"hospital": w["h"].id}, format="json").status_code == 201
    # A hospital must still be connected with MediConnect: it can't ask, and isn't listed or reachable.
    assert client_for(hidden_hu).post(HOSP, {"provider": w["shop"].id}, format="json").status_code == 400
    assert client_for(hidden_lu).get(f"{PROV}directory/?q=unlisted").json() == []
    assert client_for(hidden_lu).post(PROV, {"hospital": hidden_hu.hospital_admin.hospital_id}, format="json").status_code == 400
    assert w["hosp"].get(f"{HOSP}directory/?kind=nonsense").status_code == 400

    link = w["hosp"].post(HOSP, {"provider": w["shop"].id}, format="json").json()
    # Another pharmacy, another hospital, a patient: none of them see or touch it.
    other_shop, other_su = make_provider("pharmacy", "Other Pharmacy")
    _, other_hu = make_hospital("Other Hospital")
    assert client_for(other_su).get(PROV).json() == []
    assert client_for(other_su).post(f"{PROV}{link['id']}/accept/").status_code == 404
    assert client_for(other_hu).get(HOSP).json() == []
    patient = User.objects.create_user("p@x.com", "pw")
    assert client_for(patient).get(HOSP).status_code == 403 and client_for(patient).get(PROV).status_code == 403
    # The lab and the pharmacy use their own pages only.
    assert w["pharm"].get(HOSP).status_code == 403 and w["hosp"].get(PROV).status_code == 403


@pytest.mark.django_db
def test_the_database_allows_one_open_link_per_pair(world):
    w = world
    HospitalLink.objects.create(hospital=w["h"], provider=w["shop"], requested_by="hospital")
    with pytest.raises(IntegrityError), transaction.atomic():
        HospitalLink.objects.create(hospital=w["h"], provider=w["shop"], requested_by="provider")
    # A closed one doesn't count.
    HospitalLink.objects.create(hospital=w["h"], provider=w["lab"], requested_by="hospital", status="declined")
    HospitalLink.objects.create(hospital=w["h"], provider=w["lab"], requested_by="hospital")
