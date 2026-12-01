"""Chatbot tools for labs and pharmacies (owner request 2026-11-30, lab & pharmacy Step 10): read-only, own data only."""

import json
from datetime import datetime, time, timedelta

import pytest
from django.contrib.auth import get_user_model
from django.utils import timezone

from apps.accounts.models import PatientProfile
from apps.labs.models import HomeCollection, LabBill, LabOrder, LabOrderItem, LabTest, LabTestParameter
from apps.pharmacy.models import Medicine, Rack, Sale, SaleItem, StockBatch
from apps.providers.models import Provider, ProviderAccount, ProviderStaff

from . import roles
from .tools import ToolContext, run_tool

User = get_user_model()


def make(kind, name):
    p = Provider.objects.create(kind=kind, name=name, city="Chennai", email=f"{name.replace(' ', '.').lower()}@x.com", is_approved=True)
    user = User.objects.create_user(p.email, "pw", role=kind, first_name=name)
    ProviderAccount.objects.create(user=user, provider=p)
    return p, user


def call(user, tool, **args):
    return json.loads(run_tool(ToolContext(user), tool, json.dumps(args)))


@pytest.fixture
def lab_world(db):
    lab, user = make("lab", "City Diagnostics")
    other, other_user = make("lab", "Other Lab")
    patient = User.objects.create_user("nila@x.com", "pw", first_name="Nila", last_name="R")
    profile = PatientProfile.for_user(patient)
    profile.allergies = "Penicillin"
    profile.save()
    t = LabTest.objects.create(lab=lab, name="Fasting blood sugar", price=150, home_collection=True)
    LabTestParameter.objects.create(test=t, name="Glucose", unit="mg/dL", normal_low=70, normal_high=100)
    o = LabOrder.objects.create(lab=lab, patient=patient, source="patient")
    LabOrderItem.objects.create(order=o, test=t, name=t.name, price=150)
    theirs = LabOrder.objects.create(lab=other, patient=patient, source="patient")
    LabOrderItem.objects.create(order=theirs, test=None, name="Their test", price=1)
    tech = ProviderStaff.objects.create(provider=lab, kind="phlebotomist", full_name="Priya", join_date="2026-01-01", monthly_salary=1)
    today = timezone.localdate()
    start = datetime.combine(today, time(23, 0), tzinfo=timezone.get_current_timezone())
    HomeCollection.objects.create(order=o, collector=tech, slot_start=start, slot_end=start + timedelta(minutes=30),
                                  address="12 Lake Road, Anna Nagar", phone="98400 12345")
    LabBill.objects.create(lab=lab, order=o, patient=patient, number="CD-2026-0001", issued_on=today, subtotal=150, total=150)
    return {"lab": lab, "user": user, "other_user": other_user, "patient": patient}


def test_lab_tools_answer_from_the_labs_own_data(lab_world):
    w = lab_world
    s = call(w["user"], "lab_summary")
    assert s["lab"] == "City Diagnostics" and s["orders_to_do"]["waiting_for_a_sample"] == 1
    assert s["today"]["home_visits"] == 1 and s["money_rupees"]["pending"] == 150

    orders = call(w["user"], "lab_orders")
    assert orders["count"] == 1 and orders["orders"][0]["tests"] == ["Fasting blood sugar"]  # never the other lab's
    assert call(w["user"], "lab_orders", status="report_ready")["count"] == 0
    assert "error" in call(w["user"], "lab_orders", status="nonsense")

    visits = call(w["user"], "lab_home_visits")
    assert visits["visits"][0]["collector"] == "Priya"
    blob = json.dumps(visits) + json.dumps(orders) + json.dumps(s)
    assert "Lake Road" not in blob and "98400" not in blob and "Penicillin" not in blob  # nothing private goes to the chat

    cat = call(w["user"], "lab_tests_catalog")["tests"][0]
    assert cat["values"] == ["Glucose (mg/dL): 70–100"] and cat["home_collection"] is True
    bills = call(w["user"], "lab_bills")
    assert bills["waiting_to_be_paid_rupees"] == 150 and bills["latest_unpaid"][0]["number"] == "CD-2026-0001"

    # Another lab's chat sees only its own (empty) lab.
    assert call(w["other_user"], "lab_orders")["orders"][0]["tests"] == ["Their test"]
    assert call(w["other_user"], "lab_bills")["latest_unpaid"] == []


@pytest.fixture
def shop_world(db):
    shop, user = make("pharmacy", "Lake Pharmacy")
    other, other_user = make("pharmacy", "Other Pharmacy")
    rack = Rack.objects.create(pharmacy=shop, name="A", rows=4, columns=5)
    dolo = Medicine.objects.create(pharmacy=shop, brand_name="Dolo", generic_name="Paracetamol", strength="650 mg",
                                   sale_price=2, reorder_level=10, rack=rack, shelf_row=3, shelf_column=2)
    today = timezone.localdate()
    StockBatch.objects.create(medicine=dolo, batch_no="SOON", expiry_date=today + timedelta(days=12), quantity=6,
                              received_quantity=6, received_on=today)
    StockBatch.objects.create(medicine=dolo, batch_no="OLD", expiry_date=today - timedelta(days=1), quantity=4,
                              received_quantity=4, received_on=today)
    Medicine.objects.create(pharmacy=other, brand_name="Dolo", strength="650 mg", sale_price=2)
    sale = Sale.objects.create(pharmacy=shop, number="LP-2026-0001", subtotal=8, total=8, method="upi")
    SaleItem.objects.create(sale=sale, medicine=dolo, name="Dolo 650 mg (Tablet)", quantity=4, unit_price=2, amount=8)
    return {"user": user, "other_user": other_user}


def test_pharmacy_tools_answer_from_the_pharmacys_own_data(shop_world):
    w = shop_world
    s = call(w["user"], "pharmacy_summary")
    assert s["sales_today"] == {"bills": 1, "total_rupees": 8.0} and s["low_stock"] == 1 and s["expired_units_to_remove"] == 4

    found = call(w["user"], "find_on_shelf", query="paracet")["found"]
    assert [(f["medicine"], f["place"], f["units_in_stock"]) for f in found] == [("Dolo 650 mg", "A-3-2", 6)]
    assert "error" in call(w["user"], "find_on_shelf", query="a")
    assert call(w["user"], "find_on_shelf", query="azith")["found"] == []

    low = call(w["user"], "low_stock")
    assert low["medicines"][0]["units_in_stock"] == 6
    exp = call(w["user"], "expiring_stock", days=30)
    assert [b["batch"] for b in exp["batches"]] == ["SOON"] and exp["expired_units_still_on_the_shelf"] == 4
    assert call(w["user"], "expiring_stock", days=9999)["within_days"] == 180  # capped

    sales = call(w["user"], "pharmacy_sales")
    assert (sales["bills"], sales["paid_by"], sales["most_sold"]) == (1, {"UPI": 8.0}, [{"medicine": "Dolo 650 mg (Tablet)", "units": 4}])

    # Another pharmacy sees its own Dolo (no place, no stock), never this one's.
    theirs = call(w["other_user"], "find_on_shelf", query="dolo")["found"]
    assert [(f["place"], f["units_in_stock"]) for f in theirs] == [("no place yet", 0)]
    assert call(w["other_user"], "pharmacy_sales")["bills"] == 0


def test_each_role_can_only_run_its_own_tools(lab_world, shop_world):
    lab_user, shop_user = lab_world["user"], shop_world["user"]
    patient = lab_world["patient"]
    assert "error" in call(lab_user, "pharmacy_summary")  # a lab can't use pharmacy tools
    assert "error" in call(shop_user, "lab_orders")
    assert "error" in call(patient, "lab_summary") and "error" in call(patient, "find_on_shelf", query="dolo")
    assert set(roles.tools_for("lab")).isdisjoint(roles.tools_for("pharmacy"))
    assert not any(t in roles.tools_for("patient") for t in roles.tools_for("lab") + roles.tools_for("pharmacy"))
