"""Chat between a patient and a lab about one order (owner request 2026-12-23)."""
import pytest

from apps.labs.models import LabOrder, LabOrderItem
from apps.labs.tests import client_for, make_lab, world  # noqa: F401  (fixture)
from apps.notifications.models import Notification


def order_for(w, lab=None):
    o = LabOrder.objects.create(lab=lab or w["lab"], patient=w["patient"], source="patient")
    LabOrderItem.objects.create(order=o, test=w["cbc"], name="Complete blood count", price=400)
    return o


@pytest.mark.django_db
def test_patient_and_lab_chat_about_an_order(world, django_capture_on_commit_callbacks):
    w = world
    o = order_for(w)
    patient, lab = client_for(w["patient"]), client_for(w["lab_user"])

    with django_capture_on_commit_callbacks(execute=True):
        r = patient.post(f"/api/labs/orders/{o.id}/messages/", {"body": "  Should I fast before the CBC?  "}, format="json")
    assert r.status_code == 201 and r.json()["body"] == "Should I fast before the CBC?" and r.json()["from_lab"] is False
    n = Notification.objects.get(user=w["lab_user"], kind="lab_chat")
    assert (n.title, n.link) == ("Message from Nila R", f"/lab/orders#lab-order-{o.id}")
    assert n.message.startswith("About Complete blood count: Should I fast")

    # A second message while the first notification is unread adds no new notification.
    with django_capture_on_commit_callbacks(execute=True):
        patient.post(f"/api/labs/orders/{o.id}/messages/", {"body": "I can come at 8 am."}, format="json")
    assert Notification.objects.filter(user=w["lab_user"], kind="lab_chat").count() == 1
    assert lab.get("/api/lab/chat-unread/").json() == {str(o.id): 2}

    # The lab opens it: both read, and it answers.
    thread = lab.get(f"/api/lab/orders/{o.id}/messages/").json()
    assert [m["body"] for m in thread["messages"]] == ["Should I fast before the CBC?", "I can come at 8 am."]
    assert thread["messages"][0]["sender_name"] == "Nila R" and thread["can_write"] is True
    assert lab.get("/api/lab/chat-unread/").json() == {}
    with django_capture_on_commit_callbacks(execute=True):
        assert lab.post(f"/api/lab/orders/{o.id}/messages/", {"body": "No fasting needed for a CBC."}, format="json").status_code == 201
    n = Notification.objects.get(user=w["patient"], kind="lab_chat")
    assert (n.title, n.link) == ("Message from City Diagnostics", f"/patient/lab-tests#lab-order-{o.id}")
    assert patient.get("/api/labs/chat-unread/").json() == {str(o.id): 1}
    msgs = patient.get(f"/api/labs/orders/{o.id}/messages/").json()["messages"]
    assert msgs[-1]["sender_name"] == "City Diagnostics" and msgs[0]["read_at"] is not None


@pytest.mark.django_db
def test_only_the_orders_patient_and_lab_see_the_chat(world):
    w = world
    o = order_for(w)
    client_for(w["patient"]).post(f"/api/labs/orders/{o.id}/messages/", {"body": "Hi"}, format="json")
    from django.contrib.auth import get_user_model

    stranger = get_user_model().objects.create_user("stranger@x.com", "pw", first_name="Stranger")
    other_lab, other_lab_user = make_lab("Other Labs")
    for c, url in [(client_for(stranger), f"/api/labs/orders/{o.id}/messages/"),
                   (client_for(other_lab_user), f"/api/lab/orders/{o.id}/messages/")]:
        assert c.get(url).status_code == 404
        assert c.post(url, {"body": "x"}, format="json").status_code == 404
    # A doctor and a lab can't use the patient's side, nor a patient the lab's.
    assert client_for(w["doctor"]).get(f"/api/labs/orders/{o.id}/messages/").status_code == 403
    assert client_for(w["lab_user"]).get(f"/api/labs/orders/{o.id}/messages/").status_code == 403
    assert client_for(w["patient"]).get(f"/api/lab/orders/{o.id}/messages/").status_code == 403
    assert client_for(stranger).get("/api/labs/chat-unread/").json() == {}


@pytest.mark.django_db
def test_empty_long_and_cancelled(world):
    w = world
    o = order_for(w)
    c = client_for(w["patient"])
    assert c.post(f"/api/labs/orders/{o.id}/messages/", {"body": "   "}, format="json").status_code == 400
    assert c.post(f"/api/labs/orders/{o.id}/messages/", {"body": "x" * 1001}, format="json").status_code == 400
    c.post(f"/api/labs/orders/{o.id}/messages/", {"body": "Before cancelling"}, format="json")
    o.status = LabOrder.Status.CANCELLED
    o.save()
    r = c.post(f"/api/labs/orders/{o.id}/messages/", {"body": "Still there?"}, format="json")
    assert r.status_code == 400 and "cancelled" in r.json()["detail"]
    thread = c.get(f"/api/labs/orders/{o.id}/messages/").json()
    assert thread["can_write"] is False and len(thread["messages"]) == 1  # still readable


@pytest.mark.django_db
def test_a_walk_in_order_with_messages_is_on_test_orders(world):
    """Owner report 2026-12-23: the lab never saw a patient's message on an order it added at its counter."""
    w = world
    o = LabOrder.objects.create(lab=w["lab"], patient=w["patient"], source="lab", status="report_ready")
    LabOrderItem.objects.create(order=o, test=w["cbc"], name="Complete blood count", price=400)
    lab = client_for(w["lab_user"])
    ids = lambda: [x["id"] for x in lab.get("/api/lab/orders/?online=1").json()]  # noqa: E731
    assert o.id not in ids()  # a finished walk-in lives in Patients
    client_for(w["patient"]).post(f"/api/labs/orders/{o.id}/messages/", {"body": "Is my report final?"}, format="json")
    assert ids().count(o.id) == 1  # listed once, with its chat
    assert o.id in [x["id"] for x in lab.get("/api/lab/orders/?online=1&status=report_ready").json()]
